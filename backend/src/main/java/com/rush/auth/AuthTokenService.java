package com.rush.auth;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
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
 * Derives its signing key independently from the admission-token secret when no dedicated
 * {@code RUSH_SESSION_SECRET} is configured.
 */
@Service
public class AuthTokenService {

    private static final Logger log = LoggerFactory.getLogger(AuthTokenService.class);
    private static final String ALG = "HmacSHA256";
    private static final String ISSUER = "rush";
    private static final long TTL_SECONDS = 24L * 3600L;
    private static final Base64.Encoder B64_ENC = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder B64_DEC = Base64.getUrlDecoder();

    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final byte[] secretKey;

    public AuthTokenService(ObjectMapper objectMapper, Clock clock, RushProperties properties) {
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.secretKey = resolveSessionKey(properties);
    }

    private static byte[] resolveSessionKey(RushProperties properties) {
        String dedicated = properties.security().sessionSecret();
        boolean strict = properties.security().enforceAuth() || properties.admission().enforce();
        if (dedicated != null && !dedicated.isBlank()) {
            if (dedicated.length() < 32) {
                throw new IllegalStateException("RUSH_SESSION_SECRET must be at least 32 characters");
            }
            if (strict && isPlaceholderSecret(dedicated)) {
                throw new IllegalStateException("Refusing to start with placeholder RUSH_SESSION_SECRET in strict mode");
            }
            return dedicated.getBytes(StandardCharsets.UTF_8);
        }
        String base = properties.admission().secret();
        if (base == null || base.length() < 32) {
            throw new IllegalStateException("RUSH_ADMISSION_SECRET must be at least 32 characters");
        }
        if (strict && isPlaceholderSecret(base)) {
            throw new IllegalStateException("Refusing to start with placeholder secret in strict mode");
        }
        if (isPlaceholderSecret(base)) {
            log.warn("Deriving session signing key from development secret; set RUSH_SESSION_SECRET in production");
        }
        // Cryptographic domain separation using HMAC-SHA256 with fixed context label.
        try {
            Mac mac = Mac.getInstance(ALG);
            mac.init(new SecretKeySpec(base.getBytes(StandardCharsets.UTF_8), ALG));
            return mac.doFinal("rush-session-key-v1".getBytes(StandardCharsets.UTF_8));
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to derive session signing key", ex);
        }
    }

    private static boolean isPlaceholderSecret(String secret) {
        return secret.startsWith("dev-only-") || secret.startsWith("change-me-");
    }

    public record Claims(UUID sub, String email, String name, String role, long exp, Long iat, String iss, String jti) {
        public Claims(UUID sub, String email, String name, String role, long exp) {
            this(sub, email, name, role, exp, null, ISSUER, null);
        }
    }

    public String issue(UUID userId, String email, String displayName, String role) {
        long now = Instant.now(clock).getEpochSecond();
        long exp = now + TTL_SECONDS;
        Claims claims = new Claims(userId, email, displayName, role, exp, now, ISSUER, UUID.randomUUID().toString());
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
        if (claims.iss() != null && !ISSUER.equals(claims.iss())) {
            throw ApiException.unauthorized("AUTH_TOKEN_INVALID", "Invalid session issuer");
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
