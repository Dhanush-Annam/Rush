package com.rush.config;

import com.rush.reservation.HoldStrategy;
import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "rush")
public record RushProperties(
        Hold hold,
        Reaper reaper,
        Outbox outbox,
        Admission admission,
        Queue queue,
        RateLimit rateLimit
) {
    public record Hold(
            int ttlSeconds,
            HoldStrategy defaultStrategy,
            int maxPerUser,
            boolean redisGateEnabled
    ) {}

    public record Reaper(
            boolean enabled,
            long fixedDelayMs,
            int batchSize
    ) {}

    public record Outbox(
            boolean enabled,
            long fixedDelayMs,
            int batchSize,
            int maxAttempts
    ) {}

    public record Admission(
            String secret,
            int tokenTtlSeconds,
            boolean enforce
    ) {}

    public record Queue(
            boolean autoPromoteEnabled,
            long promoteIntervalMs,
            int promoteBatchSize
    ) {}

    public record RateLimit(
            boolean enabled,
            int maxRequests,
            int windowSeconds
    ) {}
}
