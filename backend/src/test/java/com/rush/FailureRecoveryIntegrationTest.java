package com.rush;

import com.rush.auth.AuthService;
import com.rush.auth.AuthService.AuthResponse;
import com.rush.auth.AuthService.RegisterRequest;
import com.rush.auth.SessionRevocationService;
import com.rush.common.ApiException;
import com.rush.ops.OpsService;
import com.rush.queue.RateLimiterService;
import com.rush.queue.WaitingRoomService;
import com.rush.reservation.HoldStrategy;
import com.rush.reservation.ReservationDtos.HoldSeatRequest;
import com.rush.reservation.ReservationService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.postgresql.PostgreSQLContainer;
import org.testcontainers.utility.DockerImageName;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Isolated real-container Redis outage and recovery integration test.
 * Uses dedicated PostgreSQL 17 and Redis 7 Testcontainers so pausing Redis
 * never disturbs other test contexts or any local demo containers.
 */
@SpringBootTest
@Testcontainers
@TestPropertySource(properties = {
        "spring.data.redis.timeout=500ms",
        "rush.admission.secret=7a4e91c3d82b0f65a1e4c928374650fa8b2c1d9e0f3a4b5c6d7e8f9012a3b4c5",
        "rush.admission.enforce=false",
        "rush.security.session-secret=f1e2d3c4b5a697887766554433221100fedcba9876543210abcdef1234567890",
        "rush.security.webhook-secret=9c3f8a1b2e4d6c7a8b9d0e1f2a3c4b5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b",
        "rush.security.enforce-auth=false",
        "rush.security.enforce-webhook-signature=false",
        "rush.security.rate-limit-fail-closed=true",
        "rush.chaos.enabled=false",
        "rush.seed-demo-users=false",
        "rush.queue.auto-promote-enabled=false",
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class FailureRecoveryIntegrationTest {

    private static final UUID ARENA_EVENT_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Container
    static final PostgreSQLContainer POSTGRES = new PostgreSQLContainer(DockerImageName.parse("postgres:17-alpine"));

    @Container
    static final GenericContainer<?> REDIS = new GenericContainer<>(DockerImageName.parse("redis:7-alpine"))
            .withExposedPorts(6379);

    @DynamicPropertySource
    static void registerProps(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.data.redis.host", REDIS::getHost);
        registry.add("spring.data.redis.port", () -> REDIS.getMappedPort(6379));
    }

    @Autowired
    private ReservationService reservationService;
    @Autowired
    private RateLimiterService rateLimiterService;
    @Autowired
    private SessionRevocationService sessionRevocationService;
    @Autowired
    private WaitingRoomService waitingRoomService;
    @Autowired
    private AuthService authService;
    @Autowired
    private OpsService opsService;
    @Autowired
    private JdbcTemplate jdbc;
    @Autowired
    private StringRedisTemplate redis;

    @BeforeEach
    void resetState() {
        jdbc.execute("DELETE FROM outbox_events");
        jdbc.execute("DELETE FROM idempotency_keys");
        jdbc.execute("DELETE FROM tickets");
        jdbc.execute("DELETE FROM payments");
        jdbc.execute("DELETE FROM reservations");
        jdbc.execute("UPDATE seats SET status = 'AVAILABLE', hold_token = NULL, held_by = NULL, held_until = NULL, version = 0");
        redis.getConnectionFactory().getConnection().serverCommands().flushDb();
    }

    @Test
    void redisOutageFailsClosedOnStrictPathsDegradesSafelyOnHoldsAndRecoversCleanly() throws Exception {
        UUID hotSeatId = jdbc.queryForObject(
                "SELECT id FROM seats WHERE event_id = ? ORDER BY row_label, seat_number LIMIT 1",
                UUID.class, ARENA_EVENT_ID);

        // Baseline: Redis healthy before outage.
        assertThat(opsService.systemHealth().redisUp()).isTrue();
        AuthResponse user = authService.register(new RegisterRequest(
                "outage-" + UUID.randomUUID().toString().substring(0, 6) + "@rush.local",
                "Outage Tester",
                "StrongPass#2026"
        ));
        assertThat(user.token()).isNotBlank();

        // Pause Redis container to induce real transport timeouts without changing mapped port.
        var dockerClient = REDIS.getDockerClient();
        dockerClient.pauseContainerCmd(REDIS.getContainerId()).exec();
        try {
            assertThat(opsService.systemHealth().redisUp()).isFalse();

            // Strict abuse-sensitive paths MUST fail closed with 503.
            assertThatThrownBy(() -> rateLimiterService.checkStrict("login:ip:127.0.0.1", 10, 60))
                    .isInstanceOf(ApiException.class)
                    .extracting("code").isEqualTo("RATE_LIMIT_UNAVAILABLE");

            assertThatThrownBy(() -> sessionRevocationService.isRevoked("jti-check"))
                    .isInstanceOf(ApiException.class)
                    .extracting("code").isEqualTo("AUTH_REVOCATION_UNAVAILABLE");

            assertThatThrownBy(() -> waitingRoomService.join(ARENA_EVENT_ID, "outage-user"))
                    .isInstanceOf(ApiException.class)
                    .extracting("code").isEqualTo("QUEUE_UNAVAILABLE");

            // Non-strict seat-hold fast path degrades gracefully to PostgreSQL:
            // exactly one contender wins, zero oversells.
            int contenders = 12;
            CountDownLatch ready = new CountDownLatch(contenders);
            CountDownLatch start = new CountDownLatch(1);
            AtomicInteger wins = new AtomicInteger();
            AtomicInteger conflicts = new AtomicInteger();
            AtomicInteger unexpected = new AtomicInteger();

            try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
                List<Future<?>> futures = new ArrayList<>();
                for (int i = 0; i < contenders; i++) {
                    String userId = "degraded-" + i;
                    futures.add(executor.submit(() -> {
                        ready.countDown();
                        await(start);
                        try {
                            reservationService.holdSeat(new HoldSeatRequest(
                                    ARENA_EVENT_ID, hotSeatId, userId, HoldStrategy.REDIS_GATE_POSTGRES));
                            wins.incrementAndGet();
                        } catch (ApiException ex) {
                            if ("SEAT_UNAVAILABLE".equals(ex.getCode())) {
                                conflicts.incrementAndGet();
                            } else {
                                unexpected.incrementAndGet();
                            }
                        } catch (Throwable t) {
                            unexpected.incrementAndGet();
                        }
                    }));
                }
                ready.await();
                start.countDown();
                for (Future<?> f : futures) {
                    f.get();
                }
            }

            assertThat(wins.get()).isEqualTo(1);
            assertThat(conflicts.get()).isEqualTo(contenders - 1);
            assertThat(unexpected.get()).isZero();
            Integer heldCount = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM reservations WHERE seat_id = ? AND status = 'HELD'",
                    Integer.class, hotSeatId);
            assertThat(heldCount).isEqualTo(1);
        } finally {
            dockerClient.unpauseContainerCmd(REDIS.getContainerId()).exec();
        }

        // Wait bounded window for Redis to respond again and prove full recovery.
        long recoveryStart = System.nanoTime();
        boolean recovered = false;
        while ((System.nanoTime() - recoveryStart) < 10_000_000_000L) {
            if (opsService.systemHealth().redisUp()) {
                recovered = true;
                break;
            }
            Thread.sleep(100);
        }
        assertThat(recovered).isTrue();
        assertThat(waitingRoomService.join(ARENA_EVENT_ID, "recovered-user").status()).isEqualTo("WAITING");
        assertThat(rateLimiterService.checkStrict("login:ip:127.0.0.1", 10, 60).allowed()).isTrue();
    }

    private static void await(CountDownLatch latch) {
        try {
            latch.await();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException(e);
        }
    }
}
