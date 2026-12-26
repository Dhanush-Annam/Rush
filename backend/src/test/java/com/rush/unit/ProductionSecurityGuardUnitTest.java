package com.rush.unit;

import com.rush.config.ProductionSecurityGuard;
import com.rush.config.RushProperties;
import com.rush.reservation.HoldStrategy;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class ProductionSecurityGuardUnitTest {

    private static final String ADM = "7a4e91c3d82b0f65a1e4c928374650fa8b2c1d9e0f3a4b5c6d7e8f9012a3b4c5";
    private static final String SESS = "f1e2d3c4b5a697887766554433221100fedcba9876543210abcdef1234567890";
    private static final String HOOK = "9c3f8a1b2e4d6c7a8b9d0e1f2a3c4b5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b";

    private RushProperties validProdProps() {
        return new RushProperties(
                new RushProperties.Hold(120, HoldStrategy.REDIS_GATE_POSTGRES, 4, true),
                new RushProperties.Reaper(true, 2000, 200),
                new RushProperties.Outbox(true, 500, 50, 5),
                new RushProperties.Admission(ADM, 300, true),
                new RushProperties.Queue(true, 2000, 20),
                new RushProperties.RateLimit(true, 30, 10),
                new RushProperties.Security(SESS, HOOK, true, true, true, List.of("172.16.0.0/12")),
                new RushProperties.Chaos(false),
                new RushProperties.DemoCheckout(true),
                new RushProperties.Cors(List.of("https://rush.example.com")),
                false
        );
    }

    @Test
    void acceptsStrictProdConfigurationAndAllowsDevOutsideProdProfile() {
        MockEnvironment prodEnv = new MockEnvironment();
        prodEnv.setActiveProfiles("prod");
        assertThatCode(() -> new ProductionSecurityGuard(prodEnv, validProdProps()).afterPropertiesSet())
                .doesNotThrowAnyException();

        MockEnvironment devEnv = new MockEnvironment();
        RushProperties devProps = new RushProperties(
                new RushProperties.Hold(120, HoldStrategy.POSTGRES_CONDITIONAL, 4, true),
                new RushProperties.Reaper(true, 2000, 200),
                new RushProperties.Outbox(true, 500, 50, 5),
                new RushProperties.Admission("dev-only-change-me-to-a-32-byte-random-secret-key", 300, false),
                new RushProperties.Queue(true, 2000, 20),
                new RushProperties.RateLimit(true, 100, 10),
                new RushProperties.Security(null, null, false, false, false, List.of()),
                new RushProperties.Chaos(true),
                new RushProperties.DemoCheckout(true),
                new RushProperties.Cors(List.of("http://localhost:*")),
                true
        );
        assertThatCode(() -> new ProductionSecurityGuard(devEnv, devProps).afterPropertiesSet())
                .doesNotThrowAnyException();
    }

    @Test
    void failsClosedWhenAnyCriticalProdSettingIsWeakened() {
        RushProperties base = validProdProps();

        // Missing dedicated session secret
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(), base.admission(), base.queue(), base.rateLimit(),
                new RushProperties.Security(null, HOOK, true, true, true, List.of()),
                base.chaos(), base.demoCheckout(), base.cors(), false
        ))).isInstanceOf(IllegalStateException.class);

        // Admission enforcement turned off
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(),
                new RushProperties.Admission(ADM, 300, false),
                base.queue(), base.rateLimit(), base.security(),
                base.chaos(), base.demoCheckout(), base.cors(), false
        ))).isInstanceOf(IllegalStateException.class);

        // Webhook signature turned off
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(), base.admission(), base.queue(), base.rateLimit(),
                new RushProperties.Security(SESS, HOOK, true, false, true, List.of()),
                base.chaos(), base.demoCheckout(), base.cors(), false
        ))).isInstanceOf(IllegalStateException.class);

        // Chaos re-enabled
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(), base.admission(), base.queue(), base.rateLimit(),
                base.security(), new RushProperties.Chaos(true), base.demoCheckout(), base.cors(), false
        ))).isInstanceOf(IllegalStateException.class);

        // Demo users re-enabled
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(), base.admission(), base.queue(), base.rateLimit(),
                base.security(), base.chaos(), base.demoCheckout(), base.cors(), true
        ))).isInstanceOf(IllegalStateException.class);

        // Wildcard CORS
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(), base.admission(), base.queue(), base.rateLimit(),
                base.security(), base.chaos(), base.demoCheckout(), new RushProperties.Cors(List.of("https://*")), false
        ))).isInstanceOf(IllegalStateException.class);

        // Rate-limit fail-closed turned off
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(), base.admission(), base.queue(), base.rateLimit(),
                new RushProperties.Security(SESS, HOOK, true, true, false, List.of()),
                base.chaos(), base.demoCheckout(), base.cors(), false
        ))).isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("rate-limit-fail-closed=true");

        // Rate-limit fail-closed omitted (defaults to false)
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(), base.admission(), base.queue(), base.rateLimit(),
                new RushProperties.Security(SESS, HOOK, true, true, null, List.of()),
                base.chaos(), base.demoCheckout(), base.cors(), false
        ))).isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("rate-limit-fail-closed=true");

        // Reused secrets
        assertThatThrownBy(() -> ProductionSecurityGuard.validateProductionConfiguration(new RushProperties(
                base.hold(), base.reaper(), base.outbox(), base.admission(), base.queue(), base.rateLimit(),
                new RushProperties.Security(ADM, HOOK, true, true, true, List.of()),
                base.chaos(), base.demoCheckout(), base.cors(), false
        ))).isInstanceOf(IllegalStateException.class);
    }
}
