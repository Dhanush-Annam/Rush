package com.rush.unit;

import com.rush.auth.AuthTokenService;
import com.rush.auth.AuthTokenService.Claims;
import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.reservation.HoldStrategy;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class AuthTokenServiceUnitTest {

    private static final String STRONG_SECRET = "test-strong-secret-key-with-more-than-32-chars!!";
    private static final Instant FIXED_NOW = Instant.parse("2026-12-25T10:00:00Z");

    private RushProperties props(String admissionSecret, String sessionSecret, boolean enforceAuth) {
        return new RushProperties(
                new RushProperties.Hold(120, HoldStrategy.POSTGRES_CONDITIONAL, 4, true),
                new RushProperties.Reaper(true, 2000, 200),
                new RushProperties.Outbox(true, 500, 50, 5),
                new RushProperties.Admission(admissionSecret, 300, enforceAuth),
                new RushProperties.Queue(true, 2000, 20),
                new RushProperties.RateLimit(true, 100, 10),
                new RushProperties.Security(sessionSecret, null, enforceAuth, false),
                new RushProperties.Chaos(!enforceAuth),
                new RushProperties.Cors(List.of("http://localhost:*")),
                !enforceAuth
        );
    }

    @Test
    void issueAndVerifyRoundTripPreservesClaims() {
        Clock clock = Clock.fixed(FIXED_NOW, ZoneOffset.UTC);
        AuthTokenService service = new AuthTokenService(new ObjectMapper(), clock, props(STRONG_SECRET, STRONG_SECRET + "-session", true));

        UUID userId = UUID.randomUUID();
        String token = service.issue(userId, "admin@rush.local", "Rush Admin", "ADMIN");
        Claims claims = service.verify("Bearer " + token);

        assertThat(claims.sub()).isEqualTo(userId);
        assertThat(claims.email()).isEqualTo("admin@rush.local");
        assertThat(claims.role()).isEqualTo("ADMIN");
        assertThat(claims.iss()).isEqualTo("rush");
        assertThat(claims.jti()).isNotBlank();
    }

    @Test
    void refusesPlaceholderAndReusedSecretsInStrictMode() {
        Clock clock = Clock.fixed(FIXED_NOW, ZoneOffset.UTC);
        assertThatThrownBy(() -> new AuthTokenService(
                new ObjectMapper(),
                clock,
                props("dev-only-change-me-to-a-32-byte-random-secret-key", null, true)
        )).isInstanceOf(IllegalStateException.class);

        assertThatThrownBy(() -> new AuthTokenService(
                new ObjectMapper(),
                clock,
                props("REPLACE_WITH_OPENSSL_RAND_HEX_32", null, true)
        )).isInstanceOf(IllegalStateException.class);

        assertThatThrownBy(() -> new AuthTokenService(
                new ObjectMapper(),
                clock,
                props(STRONG_SECRET, STRONG_SECRET, true)
        )).isInstanceOf(IllegalStateException.class);
    }

    @Test
    void rejectsExpiredAndTamperedTokens() {
        Clock issueClock = Clock.fixed(FIXED_NOW, ZoneOffset.UTC);
        Clock expiredClock = Clock.fixed(FIXED_NOW.plusSeconds(25 * 3600), ZoneOffset.UTC);
        RushProperties properties = props(STRONG_SECRET, null, true);

        AuthTokenService issuer = new AuthTokenService(new ObjectMapper(), issueClock, properties);
        AuthTokenService verifier = new AuthTokenService(new ObjectMapper(), expiredClock, properties);

        String token = issuer.issue(UUID.randomUUID(), "user@rush.local", "User", "USER");

        assertThatThrownBy(() -> verifier.verify("Bearer " + token))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("AUTH_TOKEN_EXPIRED");

        assertThatThrownBy(() -> issuer.verify("Bearer " + token + "tampered"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("AUTH_TOKEN_INVALID");
    }
}
