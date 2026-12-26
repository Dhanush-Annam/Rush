package com.rush.config;

import org.springframework.beans.factory.InitializingBean;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Map;

/**
 * Fails closed at startup when the {@code prod} profile is active and any critical
 * security flag, secret, or CORS origin is missing, weak, reused, or overridden insecurely.
 */
@Component
public class ProductionSecurityGuard implements InitializingBean {

    private final Environment environment;
    private final RushProperties properties;

    public ProductionSecurityGuard(Environment environment, RushProperties properties) {
        this.environment = environment;
        this.properties = properties;
    }

    @Override
    public void afterPropertiesSet() {
        if (environment.acceptsProfiles(Profiles.of("prod"))) {
            validateProductionConfiguration(properties);
        }
    }

    public static void validateProductionConfiguration(RushProperties props) {
        if (!props.security().enforceAuth()) {
            throw new IllegalStateException("Production profile requires rush.security.enforce-auth=true");
        }
        if (!props.security().enforceWebhookSignature()) {
            throw new IllegalStateException("Production profile requires rush.security.enforce-webhook-signature=true");
        }
        if (!props.admission().enforce()) {
            throw new IllegalStateException("Production profile requires rush.admission.enforce=true");
        }
        if (props.chaos().enabled()) {
            throw new IllegalStateException("Production profile requires rush.chaos.enabled=false");
        }
        if (Boolean.TRUE.equals(props.seedDemoUsers())) {
            throw new IllegalStateException("Production profile requires rush.seed-demo-users=false");
        }
        if (!props.rateLimit().enabled()) {
            throw new IllegalStateException("Production profile requires rush.rate-limit.enabled=true");
        }
        if (!Boolean.TRUE.equals(props.security().rateLimitFailClosed())) {
            throw new IllegalStateException("Production profile requires rush.security.rate-limit-fail-closed=true");
        }
        if (Boolean.FALSE.equals(props.security().cookieSecure())) {
            throw new IllegalStateException("Production profile requires rush.security.cookie-secure=true");
        }
        if (props.sse().emitterTimeoutMs() <= 0 || props.sse().emitterTimeoutMs() > 1_800_000L) {
            throw new IllegalStateException("Production profile requires finite rush.sse.emitter-timeout-ms (1..1800000)");
        }

        String admissionSecret = props.admission().secret();
        String sessionSecret = props.security().sessionSecret();
        String webhookSecret = props.security().webhookSecret();

        SecretValidator.validateStrict("RUSH_ADMISSION_SECRET", admissionSecret);
        SecretValidator.validateStrict("RUSH_SESSION_SECRET", sessionSecret);
        SecretValidator.validateStrict("RUSH_WEBHOOK_SECRET", webhookSecret);
        SecretValidator.validateDistinct(List.of(
                Map.entry("RUSH_ADMISSION_SECRET", admissionSecret),
                Map.entry("RUSH_SESSION_SECRET", sessionSecret),
                Map.entry("RUSH_WEBHOOK_SECRET", webhookSecret)
        ));

        for (String origin : props.cors().allowedOriginPatterns()) {
            if (origin == null || origin.isBlank()) {
                throw new IllegalStateException("Production CORS origins must not contain blank entries");
            }
            if (origin.contains("*")) {
                throw new IllegalStateException("Production CORS origins must be explicit origins without wildcards");
            }
            if (!origin.startsWith("https://")) {
                throw new IllegalStateException("Production CORS origins must use https://");
            }
        }
    }
}
