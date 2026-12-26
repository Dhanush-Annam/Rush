package com.rush.queue;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.config.SecretValidator;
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
 * Issues and verifies stateless HMAC-SHA256 admission tokens bound to (eventId, userId, exp).
 * Prevents clients from bypassing the virtual waiting room and calling hold endpoints directly.
 */
@Service
public class AdmissionTokenService {

    private static final Logger log = LoggerFactory.getLogger(AdmissionTokenService.class);
    private static final String HMAC_ALG = "HmacSHA256";
    private static final int MAX_TOKEN_LENGTH = 1024;
    private static final Base64.Encoder B64_ENC = Base64.getUrlEncoder().withoutPadding();
    private static final Base64.Decoder B64_DEC = Base64.getUrlDecoder();

    private final ObjectMapper objectMapper;
    private final Clock clock;
    private final byte[] secretKey;
    private final int defaultTtlSeconds;

    public AdmissionTokenService(ObjectMapper objectMapper, Clock clock, RushProperties properties) {
        this.objectMapper = objectMapper;
        this.clock = clock;
        String rawSecret = properties.admission().secret();
        if (properties.admission().enforce()) {
            SecretValidator.validateStrict("RUSH_ADMISSION_SECRET", rawSecret);
        } else {
            if (rawSecret == null || rawSecret.trim().length() < SecretValidator.MIN_SECRET_LENGTH) {
                throw new IllegalStateException("RUSH_ADMISSION_SECRET must be at least " + SecretValidator.MIN_SECRET_LENGTH + " characters");
            }
            if (SecretValidator.isPlaceholder(rawSecret)) {
                log.warn("Using default development HMAC secret; set RUSH_ADMISSION_SECRET before production deployment");
            }
        }
        this.secretKey = rawSecret.trim().getBytes(StandardCharsets.UTF_8);
        this.defaultTtlSeconds = properties.admission().tokenTtlSeconds();
    }

    public record TokenPayload(String eid, String uid, long exp) {}

    public record IssuedToken(String token, Instant expiresAt) {}

    public IssuedToken issue(UUID eventId, String userId) {
        return issue(eventId, userId, defaultTtlSeconds);
    }

    public IssuedToken issue(UUID eventId, String userId, int ttlSeconds) {
        Instant expiresAt = Instant.now(clock).plusSeconds(ttlSeconds);
        TokenPayload payload = new TokenPayload(eventId.toString(), userId, expiresAt.getEpochSecond());
        String payloadB64 = B64_ENC.encodeToString(objectMapper.writeValueAsBytes(payload));
        String sigB64 = B64_ENC.encodeToString(sign(payloadB64));
        return new IssuedToken(payloadB64 + "." + sigB64, expiresAt);
    }

    /**
     * Reads the expiration timestamp encoded inside a valid admission token.
     */
    public Instant extractExpiry(String token) {
        if (token == null || token.isBlank()) {
            return null;
        }
        String trimmed = token.trim();
        if (trimmed.length() > MAX_TOKEN_LENGTH) {
            return null;
        }
        String[] parts = trimmed.split("\\.");
        if (parts.length != 2) {
            return null;
        }
        try {
            TokenPayload payload = objectMapper.readValue(B64_DEC.decode(parts[0]), TokenPayload.class);
            return Instant.ofEpochSecond(payload.exp());
        } catch (Exception ex) {
            return null;
        }
    }

    public void verify(String token, UUID expectedEventId, String expectedUserId) {
        if (token == null || token.isBlank()) {
            throw ApiException.unauthorized(
                    "ADMISSION_TOKEN_REQUIRED",
                    "Missing X-Admission-Token header; join the virtual waiting room first"
            );
        }

        String trimmed = token.trim();
        if (trimmed.length() > MAX_TOKEN_LENGTH) {
            throw ApiException.unauthorized("ADMISSION_TOKEN_INVALID", "Malformed admission token");
        }
        String[] parts = trimmed.split("\\.");
        if (parts.length != 2) {
            throw ApiException.unauthorized("ADMISSION_TOKEN_INVALID", "Malformed admission token");
        }

        byte[] expectedSig = sign(parts[0]);
        byte[] providedSig;
        try {
            providedSig = B64_DEC.decode(parts[1]);
        } catch (IllegalArgumentException ex) {
            throw ApiException.unauthorized("ADMISSION_TOKEN_INVALID", "Invalid admission token encoding");
        }

        // Constant-time comparison prevents timing side-channel attacks.
        if (!MessageDigest.isEqual(expectedSig, providedSig)) {
            throw ApiException.unauthorized("ADMISSION_TOKEN_INVALID", "Admission token signature mismatch");
        }

        TokenPayload payload;
        try {
            byte[] json = B64_DEC.decode(parts[0]);
            payload = objectMapper.readValue(json, TokenPayload.class);
        } catch (Exception ex) {
            throw ApiException.unauthorized("ADMISSION_TOKEN_INVALID", "Corrupt admission token payload");
        }

        if (payload.exp() < Instant.now(clock).getEpochSecond()) {
            throw ApiException.unauthorized("ADMISSION_TOKEN_EXPIRED", "Admission token expired; rejoin the queue");
        }
        if (!expectedEventId.toString().equals(payload.eid()) || !expectedUserId.equals(payload.uid())) {
            throw ApiException.unauthorized(
                    "ADMISSION_TOKEN_MISMATCH",
                    "Admission token is not valid for this event or user"
            );
        }
    }

    private byte[] sign(String data) {
        try {
            Mac mac = Mac.getInstance(HMAC_ALG);
            mac.init(new SecretKeySpec(secretKey, HMAC_ALG));
            return mac.doFinal(data.getBytes(StandardCharsets.UTF_8));
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to compute HMAC-SHA256 signature", ex);
        }
    }
}
