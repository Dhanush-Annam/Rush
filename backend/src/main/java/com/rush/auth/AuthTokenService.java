package com.rush.auth;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.util.Base64;
import java.util.UUID;

/**
 * Stateless HMAC-SHA256 bearer session token service for Rush user/organizer authentication.
 */
@Service
public class AuthTokenService {

    private static final String ALG = "HmacSHA256";
    private static final long TTL_SECONDS = 24L * 3600L;
    private static final Base64.Encoder B64_ENC = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder B64_DEC = Base64.getUrlDecoder();

    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final byte[] secretKey;

    public AuthTokenService(ObjectMapper objectMapper, Clock clock, RushProperties properties) {
        this.objectMapper = objectMapper;
        this.clock = clock;
        // Domain-separate session key from admission-token key via fixed prefix.
        this.secretKey = ("session:" + properties.admission().secret()).getBytes(StandardCharsets.UTF_8);
    }

    public record Claims(UUID sub, String email, String name, String role, long exp) {}

    public String issue(UUID userId, String email, String displayName, String role) {
        long exp = Instant.now(clock).plusSeconds(TTL_SECONDS).getEpochSecond();
        Claims claims = new Claims(userId, email, displayName, role, exp);
        String body = B64_ENC.encodeToString(objectMapper.writeValueAsBytes(claims));
        String sig = B64_ENC.encodeToString(sign(body));
        return body + "." + sig;
    }

    public Claims verify(String authorizationHeader) {
        if (authorizationHeader == null || !authorizationHeader.startsWith("Bearer ")) {
            throw ApiException.unauthorized("AUTH_REQUIRED", "Missing Bearer token");
        }
        String token = authorizationHeader.substring(7).trim();
        String[] parts = token.split("\\.");
        if (parts.length != 2) {
            throw ApiException.unauthorized("AUTH_TOKEN_INVALID", "Malformed session token");
        }
        byte[] provided;
        try {
            provided = B64_DEC.decode(parts[1]);
        } catch (IllegalArgumentException ex) {
            throw ApiException.unauthorized("AUTH_TOKEN_INVALID", "Invalid token encoding");
        }
        if (!MessageDigest.isEqual(sign(parts[0]), provided)) {
            throw ApiException.unauthorized("AUTH_TOKEN_INVALID", "Invalid session signature");
        }
        Claims claims;
        try {
            claims = objectMapper.readValue(B64_DEC.decode(parts[0]), Claims.class);
        } catch (Exception ex) {
            throw ApiException.unauthorized("AUTH_TOKEN_INVALID", "Invalid session payload");
        }
        if (claims.exp() < Instant.now(clock).getEpochSecond()) {
            throw ApiException.unauthorized("AUTH_TOKEN_EXPIRED", "Session expired; sign in again");
        }
        return claims;
    }

    private byte[] sign(String data) {
        try {
            Mac mac = Mac.getInstance(ALG);
            mac.init(new SecretKeySpec(secretKey, ALG));
            return mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to sign session token", ex);
        }
    }
}
