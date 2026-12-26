package com.rush.config;

import com.rush.reservation.HoldStrategy;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.boot.context.properties.bind.ConstructorBinding;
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
        @Valid DemoCheckout demoCheckout,
        @Valid Cors cors,
        @Valid Sse sse,
        Boolean seedDemoUsers
) {
    @ConstructorBinding
    public RushProperties(
            @Valid @NotNull Hold hold,
            @Valid @NotNull Reaper reaper,
            @Valid @NotNull Outbox outbox,
            @Valid @NotNull Admission admission,
            @Valid @NotNull Queue queue,
            @Valid @NotNull RateLimit rateLimit,
            @Valid Security security,
            @Valid Chaos chaos,
            @Valid DemoCheckout demoCheckout,
            @Valid Cors cors,
            @Valid Sse sse,
            Boolean seedDemoUsers
    ) {
        this.hold = hold;
        this.reaper = reaper;
        this.outbox = outbox;
        this.admission = admission;
        this.queue = queue;
        this.rateLimit = rateLimit;
        this.security = security == null ? new Security(null, null, false, false, false, List.of(), null, null) : security;
        this.chaos = chaos == null ? new Chaos(true) : chaos;
        this.demoCheckout = demoCheckout == null ? new DemoCheckout(true) : demoCheckout;
        this.cors = cors == null ? new Cors(List.of("http://localhost:*", "http://127.0.0.1:*")) : cors;
        this.sse = sse == null ? Sse.defaults() : sse;
        this.seedDemoUsers = seedDemoUsers == null ? true : seedDemoUsers;
    }

    public RushProperties(
            Hold hold,
            Reaper reaper,
            Outbox outbox,
            Admission admission,
            Queue queue,
            RateLimit rateLimit,
            Security security,
            Chaos chaos,
            DemoCheckout demoCheckout,
            Cors cors,
            Boolean seedDemoUsers
    ) {
        this(hold, reaper, outbox, admission, queue, rateLimit, security, chaos, demoCheckout, cors, null, seedDemoUsers);
    }

    public RushProperties(
            Hold hold,
            Reaper reaper,
            Outbox outbox,
            Admission admission,
            Queue queue,
            RateLimit rateLimit,
            Security security,
            Chaos chaos,
            Cors cors,
            Boolean seedDemoUsers
    ) {
        this(hold, reaper, outbox, admission, queue, rateLimit, security, chaos, null, cors, null, seedDemoUsers);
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
            @Min(1) @Max(1000) int promoteBatchSize,
            @Min(10) @Max(100000) Integer maxSizePerEvent,
            @Min(60) @Max(604800) Integer keyTtlSeconds
    ) {
        @ConstructorBinding
        public Queue(
                boolean autoPromoteEnabled,
                long promoteIntervalMs,
                int promoteBatchSize,
                Integer maxSizePerEvent,
                Integer keyTtlSeconds
        ) {
            this.autoPromoteEnabled = autoPromoteEnabled;
            this.promoteIntervalMs = promoteIntervalMs;
            this.promoteBatchSize = promoteBatchSize;
            this.maxSizePerEvent = maxSizePerEvent == null ? 5000 : maxSizePerEvent;
            this.keyTtlSeconds = keyTtlSeconds == null ? 86400 : keyTtlSeconds;
        }

        public Queue(boolean autoPromoteEnabled, long promoteIntervalMs, int promoteBatchSize) {
            this(autoPromoteEnabled, promoteIntervalMs, promoteBatchSize, 5000, 86400);
        }
    }

    public record RateLimit(
            boolean enabled,
            @Min(1) int maxRequests,
            @Min(1) int windowSeconds
    ) {}

    public record Security(
            String sessionSecret,
            String webhookSecret,
            boolean enforceAuth,
            boolean enforceWebhookSignature,
            Boolean rateLimitFailClosed,
            List<String> trustedProxies,
            @Min(60) @Max(86400) Integer sessionTtlSeconds,
            Boolean cookieSecure
    ) {
        @ConstructorBinding
        public Security(
                String sessionSecret,
                String webhookSecret,
                boolean enforceAuth,
                boolean enforceWebhookSignature,
                Boolean rateLimitFailClosed,
                List<String> trustedProxies,
                Integer sessionTtlSeconds,
                Boolean cookieSecure
        ) {
            this.sessionSecret = sessionSecret;
            this.webhookSecret = webhookSecret;
            this.enforceAuth = enforceAuth;
            this.enforceWebhookSignature = enforceWebhookSignature;
            this.rateLimitFailClosed = rateLimitFailClosed == null ? false : rateLimitFailClosed;
            this.trustedProxies = trustedProxies == null ? List.of() : trustedProxies;
            this.sessionTtlSeconds = sessionTtlSeconds == null ? 7200 : sessionTtlSeconds;
            this.cookieSecure = cookieSecure;
        }

        public Security(
                String sessionSecret,
                String webhookSecret,
                boolean enforceAuth,
                boolean enforceWebhookSignature,
                Boolean rateLimitFailClosed,
                List<String> trustedProxies
        ) {
            this(sessionSecret, webhookSecret, enforceAuth, enforceWebhookSignature, rateLimitFailClosed, trustedProxies, 7200, null);
        }

        public Security(String sessionSecret, String webhookSecret, boolean enforceAuth, boolean enforceWebhookSignature) {
            this(sessionSecret, webhookSecret, enforceAuth, enforceWebhookSignature, false, List.of(), 7200, null);
        }
    }

    public record Sse(
            boolean enabled,
            @Min(1) @Max(10000) int maxConnections,
            @Min(1) @Max(1000) int maxConnectionsPerIp,
            @Min(1) @Max(5000) int maxConnectionsPerEvent,
            @Min(1) @Max(1000) int maxTrackedEvents,
            @Min(1000) @Max(1800000) long emitterTimeoutMs,
            @Min(1000) @Max(120000) long heartbeatIntervalMs,
            @Min(1) @Max(1000) int connectRateLimitMax,
            @Min(1) @Max(300) int connectRateLimitWindowSeconds,
            @Min(1) @Max(512) int maxPendingEventsPerClient,
            @Min(1) @Max(64) int dispatchThreads,
            @Min(1) @Max(4096) int dispatchQueueCapacity
    ) {
        public static Sse defaults() {
            return new Sse(
                    true,
                    500,
                    20,
                    200,
                    200,
                    300_000L,
                    15_000L,
                    30,
                    10,
                    32,
                    4,
                    512
            );
        }
    }

    public record Chaos(
            boolean enabled
    ) {}

    public record DemoCheckout(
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
