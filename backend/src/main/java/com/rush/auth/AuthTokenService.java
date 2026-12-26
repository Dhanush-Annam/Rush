package com.rush.auth;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.config.SecretValidator;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.util.Base64;
import java.util.List;
import java.util.Map;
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
    private static final int MAX_TOKEN_LENGTH = 2048;
    private static final long DEFAULT_TTL_SECONDS = 7200L;
    private static final Base64.Encoder B64_ENC = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder B64_DEC = Base64.getUrlDecoder();

    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final byte[] secretKey;
    private final long ttlSeconds;
    private final SessionRevocationService revocationService;

    @Autowired
    public AuthTokenService(ObjectMapper objectMapper,
                            Clock clock,
                            RushProperties properties,
                            SessionRevocationService revocationService) {
        this.objectMapper = objectMapper;
        this.clock = clock;
        this.secretKey = resolveSessionKey(properties);
        Integer configuredTtl = properties.security().sessionTtlSeconds();
        this.ttlSeconds = configuredTtl == null ? DEFAULT_TTL_SECONDS : configuredTtl.longValue();
        this.revocationService = revocationService;
    }

    public AuthTokenService(ObjectMapper objectMapper, Clock clock, RushProperties properties) {
        this(objectMapper, clock, properties, null);
    }

    private static byte[] resolveSessionKey(RushProperties properties) {
        String dedicated = properties.security().sessionSecret();
        String admission = properties.admission().secret();
        boolean strict = properties.security().enforceAuth() || properties.admission().enforce();
        if (dedicated != null && !dedicated.isBlank()) {
            if (strict) {
                SecretValidator.validateStrict("RUSH_SESSION_SECRET", dedicated);
                SecretValidator.validateDistinct(List.of(
                        Map.entry("RUSH_SESSION_SECRET", dedicated),
                        Map.entry("RUSH_ADMISSION_SECRET", admission == null ? "" : admission),
                        Map.entry("RUSH_WEBHOOK_SECRET", properties.security().webhookSecret() == null ? "" : properties.security().webhookSecret())
                ));
            } else if (dedicated.trim().length() < SecretValidator.MIN_SECRET_LENGTH) {
                throw new IllegalStateException("RUSH_SESSION_SECRET must be at least " + SecretValidator.MIN_SECRET_LENGTH + " characters");
            }
            return dedicated.trim().getBytes(StandardCharsets.UTF_8);
        }
        if (strict) {
            SecretValidator.validateStrict("RUSH_ADMISSION_SECRET", admission);
        } else if (admission == null || admission.trim().length() < SecretValidator.MIN_SECRET_LENGTH) {
            throw new IllegalStateException("RUSH_ADMISSION_SECRET must be at least " + SecretValidator.MIN_SECRET_LENGTH + " characters");
        }
        if (SecretValidator.isPlaceholder(admission)) {
            log.warn("Deriving session signing key from development secret; set RUSH_SESSION_SECRET in production");
        }
        // Cryptographic domain separation using HMAC-SHA256 with fixed context label.
        try {
            Mac mac = Mac.getInstance(ALG);
            mac.init(new SecretKeySpec(admission.trim().getBytes(StandardCharsets.UTF_8), ALG));
            return mac.doFinal("rush-session-key-v1".getBytes(StandardCharsets.UTF_8));
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to derive session signing key", ex);
        }
    }

    public record Claims(UUID sub, String email, String name, String role, long exp, Long iat, String iss, String jti) {
        public Claims(UUID sub, String email, String name, String role, long exp) {
            this(sub, email, name, role, exp, null, ISSUER, null);
        }
    }

    public String issue(UUID userId, String email, String displayName, String role) {
        long now = Instant.now(clock).getEpochSecond();
        long exp = now + ttlSeconds;
        Claims claims = new Claims(userId, email, displayName, role, exp, now, ISSUER, UUID.randomUUID().toString());
        String body = B64_ENC.encodeToString(objectMapper.writeValueAsBytes(claims));
        String sig = B64_ENC.encodeToString(sign(body));
        return body + "." + sig;
    }

    public Claims verify(String authorizationHeader) {
        Claims claims = parseAndValidate(authorizationHeader, true);
        if (revocationService != null && revocationService.isRevoked(claims.jti())) {
            throw ApiException.unauthorized("AUTH_TOKEN_REVOKED", "Session has been signed out; please sign in again");
        }
        return claims;
    }

    /**
     * Revokes the given session token's {@code jti} in Redis until its natural expiry.
     * Malformed or already-expired tokens are silently ignored so logout stays idempotent.
     */
    public void revoke(String authorizationHeader) {
        if (revocationService == null || authorizationHeader == null || authorizationHeader.isBlank()) {
            return;
        }
        Claims claims;
        try {
            claims = parseAndValidate(authorizationHeader, false);
        } catch (ApiException ex) {
            return;
        }
        long remainingSeconds = claims.exp() - Instant.now(clock).getEpochSecond();
        if (remainingSeconds > 0 && claims.jti() != null && !claims.jti().isBlank()) {
            revocationService.revoke(claims.jti(), remainingSeconds);
        }
    }

    private Claims parseAndValidate(String authorizationHeader, boolean checkExpiry) {
        if (authorizationHeader == null || !authorizationHeader.startsWith("Bearer ")) {
            throw ApiException.unauthorized("AUTH_REQUIRED", "Missing Bearer token");
        }
        String token = authorizationHeader.substring(7).trim();
        if (token.isEmpty() || token.length() > MAX_TOKEN_LENGTH) {
            throw ApiException.unauthorized("AUTH_TOKEN_INVALID", "Malformed session token");
        }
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
        if (!ISSUER.equals(claims.iss())) {
            throw ApiException.unauthorized("AUTH_TOKEN_INVALID", "Invalid session issuer");
        }
        if (checkExpiry && claims.exp() < Instant.now(clock).getEpochSecond()) {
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
