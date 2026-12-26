package com.rush.payment;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.config.SecretValidator;
import org.springframework.stereotype.Service;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Clock;
import java.time.Instant;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;

/**
 * Verifies HMAC-SHA256 webhook signatures in {@code X-Rush-Signature: t=<epoch>,v1=<hex>} format
 * with a bounded replay tolerance window.
 */
@Service
public class PaymentWebhookSignatureService {

    private static final String ALG = "HmacSHA256";
    private static final long MAX_SKEW_SECONDS = 300L;

    private final RushProperties properties;
    private final Clock clock;
    private final byte[] secret;

    public PaymentWebhookSignatureService(RushProperties properties, Clock clock) {
        this.properties = properties;
        this.clock = clock;
        String configured = properties.security().webhookSecret();
        boolean enforce = properties.security().enforceWebhookSignature();
        if (enforce) {
            SecretValidator.validateStrict("RUSH_WEBHOOK_SECRET", configured);
            SecretValidator.validateDistinct(List.of(
                    Map.entry("RUSH_WEBHOOK_SECRET", configured),
                    Map.entry("RUSH_ADMISSION_SECRET", properties.admission().secret() == null ? "" : properties.admission().secret()),
                    Map.entry("RUSH_SESSION_SECRET", properties.security().sessionSecret() == null ? "" : properties.security().sessionSecret())
            ));
        }
        this.secret = (configured == null || configured.isBlank()) ? null : configured.trim().getBytes(StandardCharsets.UTF_8);
    }

    public String sign(long timestampEpochSeconds, String rawBody) {
        if (secret == null) {
            throw new IllegalStateException("Webhook secret is not configured");
        }
        return "t=" + timestampEpochSeconds + ",v1=" + computeHex(timestampEpochSeconds + "." + rawBody);
    }

    public void verifyIfRequired(String signatureHeader, String rawBody) {
        boolean enforce = properties.security().enforceWebhookSignature();
        if (!enforce && (signatureHeader == null || signatureHeader.isBlank())) {
            return;
        }
        if (secret == null) {
            if (enforce) {
                throw ApiException.internalError("WEBHOOK_SECRET_MISSING", "Webhook verification secret is not configured");
            }
            return;
        }
        if (signatureHeader == null || signatureHeader.isBlank()) {
            throw ApiException.unauthorized("WEBHOOK_SIGNATURE_MISSING", "Missing X-Rush-Signature header");
        }

        String tsPart = null;
        String sigPart = null;
        for (String kv : signatureHeader.split(",")) {
            String[] pair = kv.trim().split("=", 2);
            if (pair.length == 2) {
                if ("t".equals(pair[0])) tsPart = pair[1];
                if ("v1".equals(pair[0])) sigPart = pair[1];
            }
        }
        if (tsPart == null || sigPart == null) {
            throw ApiException.unauthorized("WEBHOOK_SIGNATURE_INVALID", "Malformed X-Rush-Signature header");
        }

        long timestamp;
        try {
            timestamp = Long.parseLong(tsPart);
        } catch (NumberFormatException ex) {
            throw ApiException.unauthorized("WEBHOOK_SIGNATURE_INVALID", "Invalid webhook timestamp");
        }

        long now = Instant.now(clock).getEpochSecond();
        if (Math.abs(now - timestamp) > MAX_SKEW_SECONDS) {
            throw ApiException.unauthorized("WEBHOOK_SIGNATURE_EXPIRED", "Webhook timestamp outside allowed window");
        }

        byte[] expected = computeHex(timestamp + "." + rawBody).getBytes(StandardCharsets.UTF_8);
        byte[] provided = sigPart.toLowerCase().getBytes(StandardCharsets.UTF_8);
        if (!MessageDigest.isEqual(expected, provided)) {
            throw ApiException.unauthorized("WEBHOOK_SIGNATURE_INVALID", "Invalid webhook HMAC signature");
        }
    }

    private String computeHex(String payload) {
        try {
            Mac mac = Mac.getInstance(ALG);
            mac.init(new SecretKeySpec(secret, ALG));
            return HexFormat.of().formatHex(mac.doFinal(payload.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception ex) {
            throw new IllegalStateException("Failed to compute webhook HMAC", ex);
        }
    }
}
