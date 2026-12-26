package com.rush;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.event.EventRepository;
import com.rush.queue.AdmissionTokenService;
import com.rush.queue.AdmissionTokenService.IssuedToken;
import com.rush.queue.RateLimiterService;
import com.rush.queue.RateLimiterService.RateLimitResult;
import com.rush.queue.WaitingRoomService;
import com.rush.queue.WaitingRoomService.PromotionResult;
import com.rush.queue.WaitingRoomService.QueueStatsResponse;
import com.rush.queue.WaitingRoomService.QueueStatusResponse;
import com.rush.stream.EventStreamHub;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.context.TestPropertySource;

import java.time.Clock;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.spy;

@SpringBootTest
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = {
        "rush.queue.auto-promote-enabled=false",
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class WaitingRoomAndSecurityIntegrationTest {

    private static final UUID EVENT_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID OTHER_EVENT_ID = UUID.fromString("22222222-2222-2222-2222-222222222222");

    @Autowired
    private WaitingRoomService waitingRoomService;

    @Autowired
    private AdmissionTokenService tokenService;

    @Autowired
    private RateLimiterService rateLimiterService;

    @Autowired
    private StringRedisTemplate redis;

    @Autowired
    private EventStreamHub eventStreamHub;

    @Autowired
    private EventRepository eventRepository;

    @Autowired
    private RushProperties properties;

    @Autowired
    private Clock clock;

    @BeforeEach
    void flushRedis() {
        redis.getConnectionFactory().getConnection().serverCommands().flushDb();
    }

    @Test
    void waitingRoomPreservesStrictFifoOrderAndIdempotentRejoin() {
        QueueStatusResponse u1 = waitingRoomService.join(EVENT_ID, "alice");
        QueueStatusResponse u2 = waitingRoomService.join(EVENT_ID, "bob");
        QueueStatusResponse u3 = waitingRoomService.join(EVENT_ID, "carol");
        QueueStatusResponse u2Again = waitingRoomService.join(EVENT_ID, "bob");

        assertThat(u1.position()).isEqualTo(1);
        assertThat(u2.position()).isEqualTo(2);
        assertThat(u3.position()).isEqualTo(3);
        assertThat(u2Again.position()).isEqualTo(2);
        assertThat(u3.queueSize()).isEqualTo(3);

        PromotionResult promoted = waitingRoomService.promoteBatch(EVENT_ID, 2);
        assertThat(promoted.promotedCount()).isEqualTo(2);
        assertThat(promoted.promotedUserIds()).containsExactly("alice", "bob");
        assertThat(promoted.remainingWaiting()).isEqualTo(1);

        QueueStatusResponse aliceStatus = waitingRoomService.status(EVENT_ID, "alice");
        assertThat(aliceStatus.status()).isEqualTo("ADMITTED");
        assertThat(aliceStatus.admissionToken()).isNotBlank();
        assertThatCode(() -> tokenService.verify(aliceStatus.admissionToken(), EVENT_ID, "alice"))
                .doesNotThrowAnyException();

        QueueStatusResponse carolStatus = waitingRoomService.status(EVENT_ID, "carol");
        assertThat(carolStatus.status()).isEqualTo("WAITING");
        assertThat(carolStatus.position()).isEqualTo(1);
    }

    @Test
    void admissionTokenRejectsMissingTamperedExpiredOrMismatchedTokens() {
        IssuedToken valid = tokenService.issue(EVENT_ID, "alice", 60);
        assertThatCode(() -> tokenService.verify(valid.token(), EVENT_ID, "alice")).doesNotThrowAnyException();

        // Missing token
        assertThatThrownBy(() -> tokenService.verify(null, EVENT_ID, "alice"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_REQUIRED");

        // Wrong user
        assertThatThrownBy(() -> tokenService.verify(valid.token(), EVENT_ID, "mallory"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_MISMATCH");

        // Wrong event
        assertThatThrownBy(() -> tokenService.verify(valid.token(), OTHER_EVENT_ID, "alice"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_MISMATCH");

        // Tampered signature
        String tampered = valid.token().substring(0, valid.token().length() - 2) + "xx";
        assertThatThrownBy(() -> tokenService.verify(tampered, EVENT_ID, "alice"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_INVALID");

        // Expired token
        IssuedToken expired = tokenService.issue(EVENT_ID, "alice", -5);
        assertThatThrownBy(() -> tokenService.verify(expired.token(), EVENT_ID, "alice"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_EXPIRED");
    }

    @Test
    void redisRateLimiterBlocksBurstOverThreshold() {
        String key = "test-burst-" + UUID.randomUUID();
        RateLimitResult r1 = rateLimiterService.check(key, 3, 10);
        RateLimitResult r2 = rateLimiterService.check(key, 3, 10);
        RateLimitResult r3 = rateLimiterService.check(key, 3, 10);
        RateLimitResult r4 = rateLimiterService.check(key, 3, 10);

        assertThat(r1.allowed()).isTrue();
        assertThat(r1.remaining()).isEqualTo(2);
        assertThat(r2.allowed()).isTrue();
        assertThat(r3.allowed()).isTrue();
        assertThat(r3.remaining()).isZero();
        assertThat(r4.allowed()).isFalse();
        assertThat(r4.retryAfterMs()).isPositive();
    }

    @Test
    void concurrentPromoters_promoteEveryUserExactlyOnceWithValidTokensAndAccurateCounters() throws Exception {
        int totalUsers = 120;
        List<String> expectedFifo = new ArrayList<>(totalUsers);
        for (int i = 0; i < totalUsers; i++) {
            String userId = "fifo-user-" + String.format("%03d", i);
            expectedFifo.add(userId);
            waitingRoomService.join(EVENT_ID, userId);
        }

        // Two competing promoters drain in small overlapping batches simultaneously.
        CountDownLatch ready = new CountDownLatch(2);
        CountDownLatch start = new CountDownLatch(1);
        List<String> promoted = Collections.synchronizedList(new ArrayList<>());

        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            Future<?> p1 = executor.submit(() -> {
                ready.countDown();
                awaitQuietly(start);
                while (true) {
                    PromotionResult res = waitingRoomService.promoteBatch(EVENT_ID, 7);
                    promoted.addAll(res.promotedUserIds());
                    if (res.remainingWaiting() == 0 && res.promotedCount() == 0) {
                        break;
                    }
                }
            });
            Future<?> p2 = executor.submit(() -> {
                ready.countDown();
                awaitQuietly(start);
                while (true) {
                    PromotionResult res = waitingRoomService.promoteBatch(EVENT_ID, 11);
                    promoted.addAll(res.promotedUserIds());
                    if (res.remainingWaiting() == 0 && res.promotedCount() == 0) {
                        break;
                    }
                }
            });
            ready.await();
            start.countDown();
            p1.get();
            p2.get();
        }

        assertThat(promoted).hasSize(totalUsers);
        assertThat(Set.copyOf(promoted)).containsExactlyInAnyOrderElementsOf(expectedFifo);
        QueueStatsResponse stats = waitingRoomService.stats(EVENT_ID);
        assertThat(stats.waitingCount()).isZero();
        assertThat(stats.admittedCount()).isEqualTo(totalUsers);
        assertThat(redis.opsForSet().isMember("rush:queue:active_events", EVENT_ID.toString())).isFalse();

        for (String userId : expectedFifo) {
            QueueStatusResponse s = waitingRoomService.status(EVENT_ID, userId);
            assertThat(s.status()).isEqualTo("ADMITTED");
            assertThatCode(() -> tokenService.verify(s.admissionToken(), EVENT_ID, userId))
                    .doesNotThrowAnyException();
        }
    }

    @Test
    void concurrentJoinAndPromote_losesZeroUsersAndNeverStrandsActiveEvents() throws Exception {
        int totalUsers = 80;
        Set<String> allPromoted = ConcurrentHashMap.newKeySet();
        AtomicInteger dupes = new AtomicInteger();
        AtomicInteger joinsFinished = new AtomicInteger();
        CountDownLatch start = new CountDownLatch(1);

        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> joinFutures = new ArrayList<>();
            for (int i = 0; i < totalUsers; i++) {
                String userId = "race-user-" + i;
                joinFutures.add(executor.submit(() -> {
                    awaitQuietly(start);
                    waitingRoomService.join(EVENT_ID, userId);
                    // Rejoin immediately to exercise idempotent concurrent join
                    waitingRoomService.join(EVENT_ID, userId);
                    joinsFinished.incrementAndGet();
                }));
            }

            Future<?> promoter1 = executor.submit(() -> {
                awaitQuietly(start);
                while (joinsFinished.get() < totalUsers || waitingRoomService.stats(EVENT_ID).waitingCount() > 0) {
                    PromotionResult res = waitingRoomService.promoteBatch(EVENT_ID, 5);
                    for (String uid : res.promotedUserIds()) {
                        if (!allPromoted.add(uid)) {
                            dupes.incrementAndGet();
                        }
                    }
                    Thread.yield();
                }
            });
            Future<?> promoter2 = executor.submit(() -> {
                awaitQuietly(start);
                while (joinsFinished.get() < totalUsers || waitingRoomService.stats(EVENT_ID).waitingCount() > 0) {
                    PromotionResult res = waitingRoomService.promoteBatch(EVENT_ID, 5);
                    for (String uid : res.promotedUserIds()) {
                        if (!allPromoted.add(uid)) {
                            dupes.incrementAndGet();
                        }
                    }
                    Thread.yield();
                }
            });

            start.countDown();
            for (Future<?> f : joinFutures) {
                f.get();
            }
            promoter1.get();
            promoter2.get();
        }

        // Verify active_events is coherent: if any user remains waiting, active_events MUST contain EVENT_ID.
        QueueStatsResponse afterRace = waitingRoomService.stats(EVENT_ID);
        if (afterRace.waitingCount() > 0) {
            assertThat(redis.opsForSet().isMember("rush:queue:active_events", EVENT_ID.toString())).isTrue();
            PromotionResult drain = waitingRoomService.promoteBatch(EVENT_ID, totalUsers);
            for (String uid : drain.promotedUserIds()) {
                if (!allPromoted.add(uid)) {
                    dupes.incrementAndGet();
                }
            }
        }

        assertThat(dupes.get()).isZero();
        assertThat(allPromoted).hasSize(totalUsers);
        QueueStatsResponse finalStats = waitingRoomService.stats(EVENT_ID);
        assertThat(finalStats.waitingCount()).isZero();
        assertThat(finalStats.admittedCount()).isEqualTo(totalUsers);
        assertThat(redis.opsForSet().isMember("rush:queue:active_events", EVENT_ID.toString())).isFalse();
    }

    @Test
    void signingFailureMidBatch_losesZeroUsersAndRetryPreservesFifoOrderAndCounters() {
        waitingRoomService.join(EVENT_ID, "first");
        waitingRoomService.join(EVENT_ID, "second");
        waitingRoomService.join(EVENT_ID, "third");

        AdmissionTokenService flakyTokens = spy(tokenService);
        AtomicInteger calls = new AtomicInteger();
        doAnswer(invocation -> {
            if (calls.incrementAndGet() == 2) {
                throw new IllegalStateException("Simulated worker crash while signing");
            }
            return invocation.callRealMethod();
        }).when(flakyTokens).issue(any(UUID.class), any(String.class), anyInt());

        WaitingRoomService flakyRoom = new WaitingRoomService(
                redis, flakyTokens, eventStreamHub, eventRepository, properties, clock);

        assertThatThrownBy(() -> flakyRoom.promoteBatch(EVENT_ID, 3))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Simulated worker crash");

        // Zero users popped, zero tokens persisted, counter untouched, event still active.
        QueueStatsResponse midStats = waitingRoomService.stats(EVENT_ID);
        assertThat(midStats.waitingCount()).isEqualTo(3);
        assertThat(midStats.admittedCount()).isZero();
        assertThat(waitingRoomService.status(EVENT_ID, "first").status()).isEqualTo("WAITING");
        assertThat(waitingRoomService.status(EVENT_ID, "first").position()).isEqualTo(1);
        assertThat(redis.opsForSet().isMember("rush:queue:active_events", EVENT_ID.toString())).isTrue();

        // Retry succeeds cleanly in exact FIFO order.
        PromotionResult recovered = waitingRoomService.promoteBatch(EVENT_ID, 3);
        assertThat(recovered.promotedCount()).isEqualTo(3);
        assertThat(recovered.promotedUserIds()).containsExactly("first", "second", "third");
        assertThat(recovered.remainingWaiting()).isZero();

        QueueStatsResponse finalStats = waitingRoomService.stats(EVENT_ID);
        assertThat(finalStats.waitingCount()).isZero();
        assertThat(finalStats.admittedCount()).isEqualTo(3);
        assertThat(redis.opsForSet().isMember("rush:queue:active_events", EVENT_ID.toString())).isFalse();
    }

    @Test
    void staleDuplicateWaitingEntry_doesNotOverwriteTokenOrDoubleIncrementCounter() {
        waitingRoomService.join(EVENT_ID, "alice");
        waitingRoomService.join(EVENT_ID, "bob");

        PromotionResult first = waitingRoomService.promoteBatch(EVENT_ID, 1);
        assertThat(first.promotedUserIds()).containsExactly("alice");
        String originalAliceToken = waitingRoomService.status(EVENT_ID, "alice").admissionToken();

        // Simulate a stale duplicate waiting entry for alice ahead of bob
        redis.opsForZSet().add("rush:queue:" + EVENT_ID + ":waiting", "alice", 0.5);

        PromotionResult next = waitingRoomService.promoteBatch(EVENT_ID, 1);
        assertThat(next.promotedCount()).isEqualTo(1);
        assertThat(next.promotedUserIds()).containsExactly("bob");
        assertThat(next.remainingWaiting()).isZero();

        assertThat(waitingRoomService.status(EVENT_ID, "alice").admissionToken()).isEqualTo(originalAliceToken);
        assertThat(waitingRoomService.stats(EVENT_ID).admittedCount()).isEqualTo(2);
        assertThat(redis.opsForSet().isMember("rush:queue:active_events", EVENT_ID.toString())).isFalse();
    }

    private static void awaitQuietly(CountDownLatch latch) {
        try {
            latch.await();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException(e);
        }
    }
}
