package com.rush.common;

import com.rush.config.RushProperties;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/**
 * Resolves the trustworthy client IP address from servlet requests.
 *
 * <p>Forwarded headers are ONLY consulted when the direct socket peer ({@code remoteAddr})
 * matches an explicitly configured trusted proxy CIDR. {@code X-Forwarded-For} is walked
 * right-to-left, skipping trusted proxy hops, so attacker-injected leftmost entries cannot
 * spoof the client IP.
 */
@Component
public class ClientIpResolver {

    private static final Pattern IPV4_LITERAL = Pattern.compile("^(\\d{1,3}\\.){3}\\d{1,3}$");
    private static final Pattern IPV6_LITERAL = Pattern.compile("^[0-9a-fA-F:]+(%[a-zA-Z0-9._-]+)?$");

    private final List<CidrRange> trustedRanges;

    @Autowired
    public ClientIpResolver(RushProperties properties) {
        this(properties.security().trustedProxies());
    }

    public ClientIpResolver(List<String> trustedCidrs) {
        List<CidrRange> parsed = new ArrayList<>();
        if (trustedCidrs != null) {
            for (String entry : trustedCidrs) {
                if (entry == null || entry.isBlank()) {
                    continue;
                }
                for (String token : entry.split(",")) {
                    String trimmed = token.trim();
                    if (!trimmed.isEmpty()) {
                        parsed.add(CidrRange.parse(trimmed));
                    }
                }
            }
        }
        this.trustedRanges = List.copyOf(parsed);
    }

    public String resolve(HttpServletRequest request) {
        String remoteAddr = normalizeIp(request.getRemoteAddr());
        if (remoteAddr == null) {
            return "unknown";
        }
        if (trustedRanges.isEmpty() || !isTrusted(remoteAddr)) {
            return remoteAddr;
        }

        String xff = request.getHeader("X-Forwarded-For");
        if (xff != null && !xff.isBlank()) {
            String[] parts = xff.split(",");
            for (int i = parts.length - 1; i >= 0; i--) {
                String candidate = normalizeIp(parts[i]);
                if (candidate == null) {
                    continue;
                }
                if (!isTrusted(candidate)) {
                    return candidate;
                }
            }
        }

        String realIp = normalizeIp(request.getHeader("X-Real-IP"));
        if (realIp != null && !isTrusted(realIp)) {
            return realIp;
        }

        return remoteAddr;
    }

    private boolean isTrusted(String ipLiteral) {
        byte[] bytes = parseLiteralBytes(ipLiteral);
        if (bytes == null) {
            return false;
        }
        for (CidrRange range : trustedRanges) {
            if (range.matches(bytes)) {
                return true;
            }
        }
        return false;
    }

    private static String normalizeIp(String raw) {
        if (raw == null) {
            return null;
        }
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > 64) {
            return null;
        }
        if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
            trimmed = trimmed.substring(1, trimmed.length() - 1);
        }
        // Only allow numeric IP literals (never trigger DNS resolution on untrusted headers).
        if (!IPV4_LITERAL.matcher(trimmed).matches() && !(trimmed.contains(":") && IPV6_LITERAL.matcher(trimmed).matches())) {
            return null;
        }
        return parseLiteralBytes(trimmed) != null ? trimmed : null;
    }

    private static byte[] parseLiteralBytes(String literal) {
        try {
            if (IPV4_LITERAL.matcher(literal).matches()) {
                String[] octets = literal.split("\\.");
                byte[] out = new byte[4];
                for (int i = 0; i < 4; i++) {
                    int val = Integer.parseInt(octets[i]);
                    if (val < 0 || val > 255) {
                        return null;
                    }
                    out[i] = (byte) val;
                }
                return out;
            }
            if (literal.contains(":") && IPV6_LITERAL.matcher(literal).matches()) {
                return InetAddress.getByName(literal).getAddress();
            }
            return null;
        } catch (NumberFormatException | UnknownHostException ex) {
            return null;
        }
    }

    private record CidrRange(byte[] network, int prefixBits) {
        static CidrRange parse(String cidr) {
            String[] parts = cidr.split("/", 2);
            String ipPart = parts[0].trim();
            byte[] addr = parseLiteralBytes(ipPart);
            if (addr == null) {
                throw new IllegalArgumentException("Invalid trusted proxy IP/CIDR: " + cidr);
            }
            int maxBits = addr.length * 8;
            int prefix = parts.length == 2 ? Integer.parseInt(parts[1].trim()) : maxBits;
            if (prefix < 0 || prefix > maxBits) {
                throw new IllegalArgumentException("Invalid CIDR prefix length in: " + cidr);
            }
            return new CidrRange(addr, prefix);
        }

        boolean matches(byte[] candidate) {
            if (candidate.length != network.length) {
                return false;
            }
            int fullBytes = prefixBits / 8;
            int remainingBits = prefixBits % 8;
            for (int i = 0; i < fullBytes; i++) {
                if (candidate[i] != network[i]) {
                    return false;
                }
            }
            if (remainingBits > 0) {
                int mask = (0xFF << (8 - remainingBits)) & 0xFF;
                return (candidate[fullBytes] & mask) == (network[fullBytes] & mask);
            }
            return true;
        }
    }
}
