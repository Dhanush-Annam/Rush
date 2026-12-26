package com.rush.unit;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.payment.PaymentWebhookSignatureService;
import com.rush.reservation.HoldStrategy;
import org.junit.jupiter.api.Test;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class PaymentWebhookSignatureUnitTest {

    private static final String ADMISSION_SECRET = "admission-secret-key-with-more-than-thirty-two-chars!!";
    private static final String WEBHOOK_SECRET = "webhook-secret-with-more-than-thirty-two-chars!!";
    private static final Instant NOW = Instant.parse("2026-12-25T10:00:00Z");

    private RushProperties props(String webhookSecret, boolean enforce) {
        return new RushProperties(
                new RushProperties.Hold(120, HoldStrategy.POSTGRES_CONDITIONAL, 4, true),
                new RushProperties.Reaper(true, 2000, 200),
                new RushProperties.Outbox(true, 500, 50, 5),
                new RushProperties.Admission(ADMISSION_SECRET, 300, false),
                new RushProperties.Queue(true, 2000, 20),
                new RushProperties.RateLimit(true, 100, 10),
                new RushProperties.Security(null, webhookSecret, false, enforce),
                new RushProperties.Chaos(true),
                new RushProperties.Cors(List.of("http://localhost:*")),
                true
        );
    }

    @Test
    void acceptsValidSignatureAndRejectsTamperedOrStalePayloads() {
        Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        PaymentWebhookSignatureService svc = new PaymentWebhookSignatureService(props(WEBHOOK_SECRET, true), clock);
        String body = "{\"reservationId\":\"abc\",\"succeed\":true}";
        String header = svc.sign(NOW.getEpochSecond(), body);

        assertThatCode(() -> svc.verifyIfRequired(header, body)).doesNotThrowAnyException();

        assertThatThrownBy(() -> svc.verifyIfRequired(header, body.replace("true", "false")))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("WEBHOOK_SIGNATURE_INVALID");

        String stale = svc.sign(NOW.minusSeconds(600).getEpochSecond(), body);
        assertThatThrownBy(() -> svc.verifyIfRequired(stale, body))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("WEBHOOK_SIGNATURE_EXPIRED");

        assertThatThrownBy(() -> svc.verifyIfRequired(null, body))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("WEBHOOK_SIGNATURE_MISSING");
    }

    @Test
    void refusesStartupWhenEnforcedWithoutStrongUniqueSecret() {
        Clock clock = Clock.fixed(NOW, ZoneOffset.UTC);
        assertThatThrownBy(() -> new PaymentWebhookSignatureService(props("short", true), clock))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new PaymentWebhookSignatureService(props("REPLACE_WITH_OPENSSL_RAND_HEX_32", true), clock))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> new PaymentWebhookSignatureService(props(ADMISSION_SECRET, true), clock))
                .isInstanceOf(IllegalStateException.class);
    }
}
