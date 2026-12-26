package com.rush;

import com.rush.common.ApiException;
import com.rush.outbox.OutboxWorker;
import com.rush.payment.PaymentDtos.PaymentWebhookRequest;
import com.rush.payment.PaymentDtos.PaymentWebhookResponse;
import com.rush.payment.PaymentService;
import com.rush.reservation.HoldStrategy;
import com.rush.reservation.ReservationDtos.HoldSeatRequest;
import com.rush.reservation.ReservationDtos.HoldSeatResponse;
import com.rush.reservation.ReservationDtos.ReleaseSeatRequest;
import com.rush.reservation.ReservationService;
import com.rush.ticket.TicketRepository;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;

import java.time.Duration;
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

@SpringBootTest
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = {
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class BookingConcurrencyIntegrationTest {

    private static final UUID ARENA_EVENT_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Autowired
    private ReservationService reservationService;

    @Autowired
    private PaymentService paymentService;

    @Autowired
    private OutboxWorker outboxWorker;

    @Autowired
    private TicketRepository ticketRepository;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private StringRedisTemplate redis;

    @BeforeEach
    void resetDatabaseAndRedis() {
        jdbc.execute("DELETE FROM outbox_events");
        jdbc.execute("DELETE FROM idempotency_keys");
        jdbc.execute("DELETE FROM tickets");
        jdbc.execute("DELETE FROM payments");
        jdbc.execute("DELETE FROM reservations");
        jdbc.execute("UPDATE seats SET status = 'AVAILABLE', hold_token = NULL, held_by = NULL, held_until = NULL, version = 0");
        redis.getConnectionFactory().getConnection().serverCommands().flushDb();
    }

    @ParameterizedTest
    @EnumSource(HoldStrategy.class)
    void hundredUsersCompetingForSameSeat_exactlyOneWins(HoldStrategy strategy) throws Exception {
        UUID hotSeatId = findAnySeatId(ARENA_EVENT_ID);
        int contenders = 100;

        CountDownLatch ready = new CountDownLatch(contenders);
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger wins = new AtomicInteger();
        AtomicInteger conflicts = new AtomicInteger();
        AtomicInteger otherErrors = new AtomicInteger();

        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> futures = new ArrayList<>();
            for (int i = 0; i < contenders; i++) {
                String userId = "user-" + i;
                futures.add(executor.submit(() -> {
                    ready.countDown();
                    await(start);
                    try {
                        reservationService.holdSeat(new HoldSeatRequest(ARENA_EVENT_ID, hotSeatId, userId, strategy));
                        wins.incrementAndGet();
                    } catch (ApiException ex) {
                        if ("SEAT_UNAVAILABLE".equals(ex.getCode())) {
                            conflicts.incrementAndGet();
                        } else {
                            otherErrors.incrementAndGet();
                        }
                    } catch (Throwable t) {
                        otherErrors.incrementAndGet();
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
        assertThat(otherErrors.get()).isZero();
        assertThat(count("SELECT COUNT(*) FROM reservations WHERE status = 'HELD'")).isEqualTo(1);
    }

    @Test
    void fiveHundredUsersCompetingForHundredSeats_zeroOversellsAndExactTicketsIssued() throws Exception {
        List<UUID> seatIds = jdbc.queryForList(
                "SELECT id FROM seats WHERE event_id = ? ORDER BY row_label, seat_number",
                UUID.class, ARENA_EVENT_ID);
        assertThat(seatIds).hasSize(100);

        int users = 500;
        CountDownLatch ready = new CountDownLatch(users);
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger heldAndPaid = new AtomicInteger();

        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> futures = new ArrayList<>();
            for (int i = 0; i < users; i++) {
                int idx = i;
                String userId = "fan-" + idx;
                UUID preferredSeat = seatIds.get(idx % seatIds.size());
                futures.add(executor.submit(() -> {
                    ready.countDown();
                    await(start);
                    try {
                        HoldSeatResponse hold = reservationService.holdSeat(
                                new HoldSeatRequest(ARENA_EVENT_ID, preferredSeat, userId, HoldStrategy.POSTGRES_CONDITIONAL));
                        String payKey = "pay-" + hold.reservationId();
                        paymentService.processWebhook(payKey, new PaymentWebhookRequest(
                                hold.reservationId(), hold.holdToken(), userId, payKey, true, null, false));
                        heldAndPaid.incrementAndGet();
                    } catch (ApiException ex) {
                        assertThat(ex.getCode()).isEqualTo("SEAT_UNAVAILABLE");
                    }
                }));
            }
            ready.await();
            start.countDown();
            for (Future<?> f : futures) {
                f.get();
            }
        }

        // Drain transactional outbox
        int drained = outboxWorker.processBatch() + outboxWorker.processBatch() + outboxWorker.processBatch();

        assertThat(heldAndPaid.get()).isEqualTo(100);
        assertThat(drained).isEqualTo(100);
        assertThat(count("SELECT COUNT(*) FROM seats WHERE event_id = '" + ARENA_EVENT_ID + "' AND status = 'BOOKED'")).isEqualTo(100);
        assertThat(count("SELECT COUNT(*) FROM reservations WHERE status = 'CONFIRMED'")).isEqualTo(100);
        assertThat(count("SELECT COUNT(*) FROM tickets")).isEqualTo(100);
        assertThat(count("SELECT COUNT(*) FROM outbox_events WHERE status = 'PENDING'")).isZero();
        assertThat(count("""
                SELECT COUNT(*) FROM (
                    SELECT seat_id FROM reservations WHERE status = 'CONFIRMED' GROUP BY seat_id HAVING COUNT(*) > 1
                ) dup
                """)).isZero();
    }

    @Test
    void duplicatePaymentWebhooks_processedIdempotentlyOnce() throws Exception {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);
        HoldSeatResponse hold = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "alice", HoldStrategy.POSTGRES_CONDITIONAL));

        String idemKey = "webhook-key-" + UUID.randomUUID();
        PaymentWebhookRequest payload = new PaymentWebhookRequest(
                hold.reservationId(), hold.holdToken(), "alice", "prov-pay-1", true, null, false);

        int duplicates = 10;
        CountDownLatch ready = new CountDownLatch(duplicates);
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger fresh = new AtomicInteger();
        AtomicInteger replayed = new AtomicInteger();

        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> futures = new ArrayList<>();
            for (int i = 0; i < duplicates; i++) {
                futures.add(executor.submit(() -> {
                    ready.countDown();
                    await(start);
                    PaymentWebhookResponse res = paymentService.processWebhook(idemKey, payload);
                    if (res.replayed()) {
                        replayed.incrementAndGet();
                    } else {
                        fresh.incrementAndGet();
                    }
                }));
            }
            ready.await();
            start.countDown();
            for (Future<?> f : futures) {
                f.get();
            }
        }

        outboxWorker.processBatch();

        assertThat(fresh.get()).isEqualTo(1);
        assertThat(replayed.get()).isEqualTo(duplicates - 1);
        assertThat(count("SELECT COUNT(*) FROM payments")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM outbox_events")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM tickets")).isEqualTo(1);
    }

    @Test
    void latePaymentAfterHoldExpiredAndReacquired_triggersRefundWithoutOversell() throws Exception {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);

        HoldSeatResponse holdA = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "user-A", HoldStrategy.POSTGRES_CONDITIONAL),
                Duration.ofMillis(200));

        Thread.sleep(300);

        // User B legitimately takes over the expired seat
        HoldSeatResponse holdB = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "user-B", HoldStrategy.POSTGRES_CONDITIONAL));
        assertThat(holdB.holdToken()).isNotEqualTo(holdA.holdToken());

        // User A's slow payment finally succeeds after expiry
        PaymentWebhookResponse lateRes = paymentService.processWebhook("late-pay-A",
                new PaymentWebhookRequest(holdA.reservationId(), holdA.holdToken(), "user-A", "prov-late-A", true, null, false));

        assertThat(lateRes.paymentStatus()).isEqualTo("REFUND_REQUIRED");
        assertThat(lateRes.reservationStatus()).isEqualTo("REFUND_REQUIRED");

        // User B still owns the seat and confirms cleanly
        PaymentWebhookResponse resB = paymentService.processWebhook("pay-B",
                new PaymentWebhookRequest(holdB.reservationId(), holdB.holdToken(), "user-B", "prov-B", true, null, false));
        assertThat(resB.reservationStatus()).isEqualTo("CONFIRMED");

        outboxWorker.processBatch();

        assertThat(count("SELECT COUNT(*) FROM tickets")).isEqualTo(1);
        String owner = jdbc.queryForObject("SELECT user_id FROM tickets", String.class);
        assertThat(owner).isEqualTo("user-B");
        assertThat(count("SELECT COUNT(*) FROM outbox_events WHERE event_type = 'PAYMENT_REFUND_REQUESTED' AND status = 'PUBLISHED'")).isEqualTo(1);
        // Full compensating saga verification: outbox worker settled User A's payment to REFUNDED.
        assertThat(count("SELECT COUNT(*) FROM payments WHERE provider_payment_id = 'prov-late-A' AND status = 'REFUNDED'")).isEqualTo(1);
    }

    @Test
    void crashAfterCommit_recoversViaIdempotentRetryAndOutboxWorker() {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);
        HoldSeatResponse hold = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "bob", HoldStrategy.POSTGRES_CONDITIONAL));

        String idemKey = "crash-test-key";
        PaymentWebhookRequest crashReq = new PaymentWebhookRequest(
                hold.reservationId(), hold.holdToken(), "bob", "prov-bob-1", true, null, true);

        assertThatThrownBy(() -> paymentService.processWebhook(idemKey, crashReq))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("Simulated process crash");

        // Database commit DID survive the post-commit crash
        assertThat(count("SELECT COUNT(*) FROM reservations WHERE status = 'CONFIRMED'")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM outbox_events WHERE status = 'PENDING' AND event_type = 'RESERVATION_CONFIRMED'")).isEqualTo(1);

        // Retrying with the same Idempotency-Key and same domain payload (without crash flag) replays cleanly!
        PaymentWebhookRequest retryReq = new PaymentWebhookRequest(
                hold.reservationId(), hold.holdToken(), "bob", "prov-bob-1", true, null, false);
        PaymentWebhookResponse replayed = paymentService.processWebhook(idemKey, retryReq);
        assertThat(replayed.replayed()).isTrue();
        assertThat(replayed.reservationStatus()).isEqualTo("CONFIRMED");

        // Outbox worker still guarantees exact-once ticket issuance despite the HTTP crash!
        outboxWorker.processBatch();
        assertThat(count("SELECT COUNT(*) FROM tickets WHERE user_id = 'bob'")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM payments")).isEqualTo(1);
    }

    @Test
    void perUserSeatCapCannotBeBypassedUnderParallelRequests() throws Exception {
        List<UUID> seatIds = jdbc.queryForList(
                "SELECT id FROM seats WHERE event_id = ? ORDER BY row_label, seat_number LIMIT 15",
                UUID.class, ARENA_EVENT_ID);

        CountDownLatch ready = new CountDownLatch(seatIds.size());
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger wins = new AtomicInteger();
        AtomicInteger capped = new AtomicInteger();

        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> futures = new ArrayList<>();
            for (UUID seatId : seatIds) {
                futures.add(executor.submit(() -> {
                    ready.countDown();
                    await(start);
                    try {
                        reservationService.holdSeat(
                                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "hoarder", HoldStrategy.POSTGRES_CONDITIONAL));
                        wins.incrementAndGet();
                    } catch (ApiException ex) {
                        if ("USER_SEAT_LIMIT_REACHED".equals(ex.getCode())) {
                            capped.incrementAndGet();
                        }
                    }
                }));
            }
            ready.await();
            start.countDown();
            for (Future<?> f : futures) {
                f.get();
            }
        }

        assertThat(wins.get()).isEqualTo(4);
        assertThat(capped.get()).isEqualTo(seatIds.size() - 4);
    }

    @Test
    void outboxTicketIssuanceIsIdempotentUnderReplay() {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);
        HoldSeatResponse hold = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "carol", HoldStrategy.POSTGRES_CONDITIONAL));

        boolean first = ticketRepository.issueTicketIdempotently(
                hold.reservationId(), ARENA_EVENT_ID, seatId, "carol", hold.seatCode());
        boolean second = ticketRepository.issueTicketIdempotently(
                hold.reservationId(), ARENA_EVENT_ID, seatId, "carol", hold.seatCode());

        assertThat(first).isTrue();
        assertThat(second).isFalse();
        assertThat(count("SELECT COUNT(*) FROM tickets")).isEqualTo(1);
    }

    @Test
    void outboxWorkerCrashBeforePublish_retriesIdempotentlyWithoutDuplicateTicket() {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);
        HoldSeatResponse hold = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "dave", HoldStrategy.POSTGRES_CONDITIONAL));

        paymentService.processWebhook("dave-pay-1", new PaymentWebhookRequest(
                hold.reservationId(), hold.holdToken(), "dave", "prov-dave-1", true, null, false));

        // Simulate a worker that issued the ticket and crashed right before marking outbox_events PUBLISHED.
        ticketRepository.issueTicketIdempotently(
                hold.reservationId(), ARENA_EVENT_ID, seatId, "dave", hold.seatCode());
        assertThat(count("SELECT COUNT(*) FROM outbox_events WHERE status = 'PENDING'")).isEqualTo(1);

        // Next worker drains the still-PENDING event cleanly with zero duplicate tickets.
        int processed = outboxWorker.processBatch();
        assertThat(processed).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM outbox_events WHERE status = 'PUBLISHED'")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM tickets WHERE user_id = 'dave'")).isEqualTo(1);
    }

    @Test
    void concurrentSameProviderPaymentIdWithDifferentIdempotencyKeys_returnsSingleChargeAndReplays() throws Exception {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);
        HoldSeatResponse hold = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "erin", HoldStrategy.POSTGRES_CONDITIONAL));

        String providerPaymentId = "prov-shared-" + UUID.randomUUID();
        PaymentWebhookRequest req = new PaymentWebhookRequest(
                hold.reservationId(), hold.holdToken(), "erin", providerPaymentId, true, null, false);

        int contenders = 12;
        CountDownLatch ready = new CountDownLatch(contenders);
        CountDownLatch start = new CountDownLatch(1);
        AtomicInteger fresh = new AtomicInteger();
        AtomicInteger replayed = new AtomicInteger();
        AtomicInteger errors = new AtomicInteger();

        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> futures = new ArrayList<>();
            for (int i = 0; i < contenders; i++) {
                String distinctKey = "distinct-idem-key-" + i + "-" + UUID.randomUUID();
                futures.add(executor.submit(() -> {
                    ready.countDown();
                    await(start);
                    try {
                        PaymentWebhookResponse res = paymentService.processWebhook(distinctKey, req);
                        assertThat(res.paymentStatus()).isEqualTo("SUCCEEDED");
                        assertThat(res.reservationStatus()).isEqualTo("CONFIRMED");
                        if (res.replayed()) {
                            replayed.incrementAndGet();
                        } else {
                            fresh.incrementAndGet();
                        }
                    } catch (Throwable t) {
                        errors.incrementAndGet();
                    }
                }));
            }
            ready.await();
            start.countDown();
            for (Future<?> f : futures) {
                f.get();
            }
        }

        outboxWorker.processBatch();

        assertThat(errors.get()).isZero();
        assertThat(fresh.get()).isEqualTo(1);
        assertThat(replayed.get()).isEqualTo(contenders - 1);
        assertThat(count("SELECT COUNT(*) FROM payments")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM outbox_events")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM tickets")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM idempotency_keys WHERE status = 'COMPLETED'")).isEqualTo(contenders);

        // Same providerPaymentId with different key and conflicting outcome -> 422
        assertThatThrownBy(() -> paymentService.processWebhook("conflict-key-" + UUID.randomUUID(),
                new PaymentWebhookRequest(hold.reservationId(), hold.holdToken(), "erin", providerPaymentId, false, "DECLINED", false)))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("IDEMPOTENCY_KEY_REUSED");
    }

    @Test
    void secondProviderPaymentOnConfirmedReservation_flagsRefundWithoutContradictoryStatusOrDuplicateTicket() {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);
        HoldSeatResponse hold = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "frank", HoldStrategy.REDIS_GATE_POSTGRES));

        PaymentWebhookResponse first = paymentService.processWebhook("frank-key-1",
                new PaymentWebhookRequest(hold.reservationId(), hold.holdToken(), "frank", "prov-frank-1", true, null, false));
        assertThat(first.paymentStatus()).isEqualTo("SUCCEEDED");
        assertThat(first.reservationStatus()).isEqualTo("CONFIRMED");

        // Redis seat gate must be released after commit of CONFIRMED booking
        assertThat(redis.hasKey("rush:seat-gate:" + ARENA_EVENT_ID + ":" + seatId)).isFalse();

        // A second independent providerPaymentId succeeds against an already-CONFIRMED reservation
        PaymentWebhookResponse second = paymentService.processWebhook("frank-key-2",
                new PaymentWebhookRequest(hold.reservationId(), hold.holdToken(), "frank", "prov-frank-2", true, null, false));
        assertThat(second.paymentStatus()).isEqualTo("REFUND_REQUIRED");
        assertThat(second.reservationStatus()).isEqualTo("CONFIRMED");

        // Late failure arriving after CONFIRMED must NOT release seat or flip reservation status
        assertThatThrownBy(() -> paymentService.processWebhook("frank-key-3",
                new PaymentWebhookRequest(hold.reservationId(), hold.holdToken(), "frank", "prov-frank-3", false, "LATE_FAIL", false)))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("INVALID_RESERVATION_STATE");

        outboxWorker.processBatch();

        assertThat(jdbc.queryForObject("SELECT status FROM seats WHERE id = ?", String.class, seatId)).isEqualTo("BOOKED");
        assertThat(jdbc.queryForObject("SELECT status FROM reservations WHERE id = ?", String.class, hold.reservationId())).isEqualTo("CONFIRMED");
        assertThat(count("SELECT COUNT(*) FROM tickets")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM payments WHERE status = 'SUCCEEDED'")).isEqualTo(1);
        assertThat(count("SELECT COUNT(*) FROM payments WHERE status = 'REFUNDED'")).isEqualTo(1);
    }

    @Test
    void sameProviderPaymentIdWithDifferentFailureReasonAndDifferentKey_isRejected() {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);
        HoldSeatResponse hold = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "grace", HoldStrategy.REDIS_GATE_POSTGRES));

        String providerPaymentId = "prov-fail-" + UUID.randomUUID();
        PaymentWebhookResponse first = paymentService.processWebhook("grace-k1",
                new PaymentWebhookRequest(hold.reservationId(), hold.holdToken(), "grace", providerPaymentId, false, "DECLINED", false));
        assertThat(first.paymentStatus()).isEqualTo("FAILED");
        assertThat(redis.hasKey("rush:seat-gate:" + ARENA_EVENT_ID + ":" + seatId)).isFalse();

        // Identical failure reason (or null defaulting to DECLINED) replays cleanly
        PaymentWebhookResponse replay = paymentService.processWebhook("grace-k2",
                new PaymentWebhookRequest(hold.reservationId(), hold.holdToken(), "grace", providerPaymentId, false, null, false));
        assertThat(replay.replayed()).isTrue();
        assertThat(replay.paymentStatus()).isEqualTo("FAILED");

        // Different failure reason is rejected as fingerprint mismatch
        assertThatThrownBy(() -> paymentService.processWebhook("grace-k3",
                new PaymentWebhookRequest(hold.reservationId(), hold.holdToken(), "grace", providerPaymentId, false, "SUSPECTED_FRAUD", false)))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("IDEMPOTENCY_KEY_REUSED");
    }

    @ParameterizedTest
    @EnumSource(HoldStrategy.class)
    void holdExpiryUsesDatabaseClock_allStrategiesHonorExpiredDbTimestampAndTriggerLateRefund(HoldStrategy strategy) {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);

        HoldSeatResponse holdA = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "clock-A", strategy),
                Duration.ofSeconds(120));

        // Simulate hold expiry directly on PostgreSQL clock without waiting wall-clock TTL.
        jdbc.update("UPDATE seats SET held_until = now() - interval '5 seconds' WHERE id = ?", seatId);
        jdbc.update("UPDATE reservations SET expires_at = now() - interval '5 seconds' WHERE id = ?", holdA.reservationId());

        if (strategy == HoldStrategy.REDIS_GATE_POSTGRES) {
            // Redis gate key is still active until reaper releases it after PostgreSQL expiry commit.
            assertThat(redis.hasKey("rush:seat-gate:" + ARENA_EVENT_ID + ":" + seatId)).isTrue();
            int reaped = reservationService.reapExpiredHolds(10);
            assertThat(reaped).isEqualTo(1);
            assertThat(redis.hasKey("rush:seat-gate:" + ARENA_EVENT_ID + ":" + seatId)).isFalse();
        }

        // All three strategies allow User B to claim the expired seat cleanly using DB clock.
        HoldSeatResponse holdB = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "clock-B", strategy));
        assertThat(holdB.holdToken()).isNotEqualTo(holdA.holdToken());

        // User A's late payment triggers REFUND_REQUIRED and never disturbs User B.
        PaymentWebhookResponse lateA = paymentService.processWebhook("clock-pay-A-" + strategy,
                new PaymentWebhookRequest(holdA.reservationId(), holdA.holdToken(), "clock-A", "prov-clock-A-" + strategy, true, null, false));
        assertThat(lateA.paymentStatus()).isEqualTo("REFUND_REQUIRED");
        assertThat(lateA.reservationStatus()).isEqualTo("REFUND_REQUIRED");

        PaymentWebhookResponse okB = paymentService.processWebhook("clock-pay-B-" + strategy,
                new PaymentWebhookRequest(holdB.reservationId(), holdB.holdToken(), "clock-B", "prov-clock-B-" + strategy, true, null, false));
        assertThat(okB.reservationStatus()).isEqualTo("CONFIRMED");

        outboxWorker.processBatch();
        assertThat(count("SELECT COUNT(*) FROM tickets")).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT user_id FROM tickets", String.class)).isEqualTo("clock-B");
        assertThat(redis.hasKey("rush:seat-gate:" + ARENA_EVENT_ID + ":" + seatId)).isFalse();
    }

    @Test
    void releaseHoldReleasesRedisGateOnlyAfterCommitAndWhenOwned() {
        UUID seatId = findAnySeatId(ARENA_EVENT_ID);
        HoldSeatResponse hold = reservationService.holdSeat(
                new HoldSeatRequest(ARENA_EVENT_ID, seatId, "heidi", HoldStrategy.REDIS_GATE_POSTGRES));

        String gateKey = "rush:seat-gate:" + ARENA_EVENT_ID + ":" + seatId;
        assertThat(redis.opsForValue().get(gateKey)).isEqualTo(hold.holdToken().toString());

        reservationService.releaseHold(hold.reservationId(), new ReleaseSeatRequest("heidi", hold.holdToken()));
        assertThat(redis.hasKey(gateKey)).isFalse();
        assertThat(jdbc.queryForObject("SELECT status FROM seats WHERE id = ?", String.class, seatId)).isEqualTo("AVAILABLE");
    }

    private UUID findAnySeatId(UUID eventId) {
        return jdbc.queryForObject(
                "SELECT id FROM seats WHERE event_id = ? ORDER BY row_label, seat_number LIMIT 1",
                UUID.class, eventId);
    }

    private int count(String sql) {
        Integer n = jdbc.queryForObject(sql, Integer.class);
        return n == null ? 0 : n;
    }

    private void await(CountDownLatch latch) {
        try {
            latch.await();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException(e);
        }
    }
}
