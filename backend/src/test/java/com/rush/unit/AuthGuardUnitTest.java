package com.rush.unit;

import com.rush.auth.AuthGuard;
import com.rush.auth.AuthTokenService;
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

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class AuthGuardUnitTest {

    private static final String SECRET = "guard-test-strong-secret-key-with-at-least-32-chars";
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-12-25T10:00:00Z"), ZoneOffset.UTC);

    private RushProperties props(boolean enforceAuth) {
        return new RushProperties(
                new RushProperties.Hold(120, HoldStrategy.POSTGRES_CONDITIONAL, 4, true),
                new RushProperties.Reaper(true, 2000, 200),
                new RushProperties.Outbox(true, 500, 50, 5),
                new RushProperties.Admission(SECRET, 300, enforceAuth),
                new RushProperties.Queue(true, 2000, 20),
                new RushProperties.RateLimit(true, 100, 10),
                new RushProperties.Security(SECRET + "-sess", null, enforceAuth, false),
                new RushProperties.Chaos(!enforceAuth),
                new RushProperties.Cors(List.of("http://localhost:*")),
                !enforceAuth
        );
    }

    @Test
    void enforcesAdminRoleAndStrictOwnership() {
        RushProperties strict = props(true);
        AuthTokenService tokens = new AuthTokenService(new ObjectMapper(), CLOCK, strict);
        AuthGuard guard = new AuthGuard(tokens, strict);

        String userToken = "Bearer " + tokens.issue(UUID.randomUUID(), "alice@rush.local", "Alice", "USER");
        String adminToken = "Bearer " + tokens.issue(UUID.randomUUID(), "admin@rush.local", "Admin", "ADMIN");

        assertThatThrownBy(() -> guard.requireAdmin(null))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("AUTH_REQUIRED");

        assertThatThrownBy(() -> guard.requireAdmin(userToken))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMIN_REQUIRED");

        assertThatCode(() -> guard.requireAdmin(adminToken)).doesNotThrowAnyException();

        assertThatThrownBy(() -> guard.verifyOwnershipIfRequired(null, "alice@rush.local"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("AUTH_REQUIRED");

        assertThatThrownBy(() -> guard.verifyOwnershipIfRequired(userToken, "bob@rush.local"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("FORBIDDEN_RESOURCE");

        assertThatCode(() -> guard.verifyOwnershipIfRequired(userToken, "alice@rush.local"))
                .doesNotThrowAnyException();

        assertThatCode(() -> guard.verifyOwnershipIfRequired(adminToken, "bob@rush.local"))
                .doesNotThrowAnyException();
    }

    @Test
    void devModeAllowsGuestCallsButStillBlocksSpoofingWithToken() {
        RushProperties dev = props(false);
        AuthTokenService tokens = new AuthTokenService(new ObjectMapper(), CLOCK, dev);
        AuthGuard guard = new AuthGuard(tokens, dev);

        String userToken = "Bearer " + tokens.issue(UUID.randomUUID(), "alice@rush.local", "Alice", "USER");

        assertThatCode(() -> guard.verifyOwnershipIfRequired(null, "guest-demo")).doesNotThrowAnyException();
        assertThatThrownBy(() -> guard.verifyOwnershipIfRequired(userToken, "bob@rush.local"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("FORBIDDEN_RESOURCE");
    }
}
