package com.rush.config;

import com.rush.reservation.HoldStrategy;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.validation.annotation.Validated;

import java.util.List;

@Validated
@ConfigurationProperties(prefix = "rush")
public record RushProperties(
        @Valid @NotNull Hold hold,
        @Valid @NotNull Reaper reaper,
        @Valid @NotNull Outbox outbox,
        @Valid @NotNull Admission admission,
        @Valid @NotNull Queue queue,
        @Valid @NotNull RateLimit rateLimit,
        @Valid Security security,
        @Valid Chaos chaos,
        @Valid Cors cors,
        Boolean seedDemoUsers
) {
    public RushProperties {
        if (security == null) {
            security = new Security(null, null, false, false);
        }
        if (chaos == null) {
            chaos = new Chaos(true);
        }
        if (cors == null) {
            cors = new Cors(List.of("http://localhost:*", "http://127.0.0.1:*"));
        }
        if (seedDemoUsers == null) {
            seedDemoUsers = true;
        }
    }

    public record Hold(
            @Min(10) @Max(3600) int ttlSeconds,
            @NotNull HoldStrategy defaultStrategy,
            @Min(1) @Max(20) int maxPerUser,
            boolean redisGateEnabled
    ) {}

    public record Reaper(
            boolean enabled,
            @Min(100) long fixedDelayMs,
            @Min(1) @Max(5000) int batchSize
    ) {}

    public record Outbox(
            boolean enabled,
            @Min(100) long fixedDelayMs,
            @Min(1) @Max(1000) int batchSize,
            @Min(1) @Max(20) int maxAttempts
    ) {}

    public record Admission(
            @NotBlank String secret,
            @Min(10) @Max(86400) int tokenTtlSeconds,
            boolean enforce
    ) {}

    public record Queue(
            boolean autoPromoteEnabled,
            @Min(100) long promoteIntervalMs,
            @Min(1) @Max(1000) int promoteBatchSize
    ) {}

    public record RateLimit(
            boolean enabled,
            @Min(1) int maxRequests,
            @Min(1) int windowSeconds
    ) {}

    public record Security(
            String sessionSecret,
            String webhookSecret,
            boolean enforceAuth,
            boolean enforceWebhookSignature
    ) {}

    public record Chaos(
            boolean enabled
    ) {}

    public record Cors(
            List<String> allowedOriginPatterns
    ) {
        public Cors {
            if (allowedOriginPatterns == null || allowedOriginPatterns.isEmpty()) {
                allowedOriginPatterns = List.of("http://localhost:*", "http://127.0.0.1:*");
            }
        }
    }
}
