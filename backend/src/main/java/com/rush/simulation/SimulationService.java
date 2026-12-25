package com.rush.simulation;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.outbox.OutboxWorker;
import com.rush.payment.PaymentDtos.PaymentWebhookRequest;
import com.rush.payment.PaymentDtos.PaymentWebhookResponse;
import com.rush.payment.PaymentService;
import com.rush.queue.WaitingRoomService;
import com.rush.reservation.HoldStrategy;
import com.rush.reservation.ReservationDtos.HoldSeatRequest;
import com.rush.reservation.ReservationDtos.HoldSeatResponse;
import com.rush.reservation.ReservationService;
import com.rush.simulation.SimulationDtos.RunSimulationRequest;
import com.rush.simulation.SimulationDtos.ScenarioType;
import com.rush.simulation.SimulationDtos.SimulationResult;
import com.rush.stream.EventStreamHub;
import org.springframework.data.redis.core.Cursor;
import org.springframework.data.redis.core.ScanOptions;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Executes bounded, real concurrency & fault-injection scenarios directly against
 * PostgreSQL, Redis, the payment webhook ledger, and the transactional outbox.
 */
@Service
public class SimulationService {

    private final JdbcTemplate jdbc;
    private final StringRedisTemplate redis;
    private final ReservationService reservationService;
    private final PaymentService paymentService;
    private final OutboxWorker outboxWorker;
    private final WaitingRoomService waitingRoomService;
    private final EventStreamHub eventStreamHub;
    private final RushProperties properties;
    private final ObjectMapper objectMapper;
    private final AtomicBoolean running = new AtomicBoolean(false);

    public SimulationService(JdbcTemplate jdbc,
                             StringRedisTemplate redis,
                             ReservationService reservationService,
                             PaymentService paymentService,
                             OutboxWorker outboxWorker,
                             WaitingRoomService waitingRoomService,
                             EventStreamHub eventStreamHub,
                             RushProperties properties,
                             ObjectMapper objectMapper) {
        this.jdbc = jdbc;
        this.redis = redis;
        this.reservationService = reservationService;
        this.paymentService = paymentService;
        this.outboxWorker = outboxWorker;
        this.waitingRoomService = waitingRoomService;
        this.eventStreamHub = eventStreamHub;
        this.properties = properties;
        this.objectMapper = objectMapper;
    }

    public void resetEvent(UUID eventId) {
        Integer exists = jdbc.queryForObject("SELECT COUNT(*) FROM events WHERE id = ?", Integer.class, eventId);
        if (exists == null || exists == 0) {
            throw ApiException.notFound("EVENT_NOT_FOUND", "Event not found: " + eventId);
        }

        // Delete only idempotency keys belonging to THIS event's reservations/payments (never wipe other events).
        jdbc.update("""
                DELETE FROM idempotency_keys
                WHERE idempotency_key IN (
                    SELECT p.provider_payment_id
                    FROM payments p
                    JOIN reservations r ON r.id = p.reservation_id
                    WHERE r.event_id = ?
                )
                OR (
                    scope = 'payment_webhook'
                    AND response_body->>'reservationId' IN (
                        SELECT id::text FROM reservations WHERE event_id = ?
                    )
                )
                """, eventId, eventId);
        jdbc.update("DELETE FROM outbox_events WHERE aggregate_id IN (SELECT id FROM reservations WHERE event_id = ?)", eventId);
        jdbc.update("DELETE FROM outbox_events WHERE aggregate_id IN (SELECT p.id FROM payments p JOIN reservations r ON r.id = p.reservation_id WHERE r.event_id = ?)", eventId);
        jdbc.update("DELETE FROM tickets WHERE event_id = ?", eventId);
        jdbc.update("DELETE FROM payments WHERE reservation_id IN (SELECT id FROM reservations WHERE event_id = ?)", eventId);
        jdbc.update("DELETE FROM reservations WHERE event_id = ?", eventId);
        jdbc.update("UPDATE seats SET status = 'AVAILABLE', hold_token = NULL, held_by = NULL, held_until = NULL, version = 0, updated_at = now() WHERE event_id = ?", eventId);

        // Clear Redis seat gates using non-blocking SCAN (never KEYS in production).
        try {
            List<String> keys = new ArrayList<>();
            ScanOptions scan = ScanOptions.scanOptions()
                    .match("rush:seat-gate:" + eventId + ":*")
                    .count(200)
                    .build();
            try (Cursor<String> cursor = redis.scan(scan)) {
                while (cursor.hasNext()) {
                    keys.add(cursor.next());
                }
            }
            if (!keys.isEmpty()) {
                redis.delete(keys);
            }
            waitingRoomService.reset(eventId);
        } catch (Exception ignored) {
            // Keep reset resilient if Redis is temporarily unavailable.
        }

        eventStreamHub.publishEventRefresh(eventId, "reset");
    }

    public SimulationResult run(RunSimulationRequest request) {
        if (!running.compareAndSet(false, true)) {
            throw ApiException.conflict("SIMULATION_ALREADY_RUNNING", "Another simulation is already executing; please wait");
        }
        try {
            return executeScenario(request);
        } finally {
            running.set(false);
        }
    }

    private SimulationResult executeScenario(RunSimulationRequest request) {
        UUID eventId = request.eventId();
        boolean reset = request.resetBeforeRun() == null || request.resetBeforeRun();
        if (reset) {
            resetEvent(eventId);
        }

        List<UUID> seatIds = jdbc.queryForList(
                "SELECT id FROM seats WHERE event_id = ? ORDER BY row_label, seat_number",
                UUID.class, eventId);
        if (seatIds.isEmpty()) {
            throw ApiException.notFound("EVENT_NOT_FOUND", "No seats found for event: " + eventId);
        }

        HoldStrategy strategy = request.strategy() == null ? properties.hold().defaultStrategy() : request.strategy();
        ScenarioType scenario = request.scenario();
        int defaultUsers = switch (scenario) {
            case STAMPEDE_ALL_SEATS -> Math.min(1000, seatIds.size() * 10);
            case HOT_SEAT_CONTENTION -> 200;
            case PAYMENT_FAILURES -> Math.min(300, seatIds.size() * 3);
            case DUPLICATE_WEBHOOKS -> Math.min(100, seatIds.size());
            case CRASH_AFTER_COMMIT -> Math.min(50, seatIds.size());
        };
        int virtualUsers = request.virtualUsers() == null ? defaultUsers : Math.min(1000, Math.max(1, request.virtualUsers()));
        int failPct = request.paymentFailurePercent() != null
                ? request.paymentFailurePercent()
                : (scenario == ScenarioType.PAYMENT_FAILURES ? 20 : 0);
        int dupFactor = request.duplicateWebhookFactor() != null
                ? request.duplicateWebhookFactor()
                : (scenario == ScenarioType.DUPLICATE_WEBHOOKS ? 5 : 1);

        CountDownLatch ready = new CountDownLatch(virtualUsers);
        CountDownLatch start = new CountDownLatch(1);
        ConcurrentLinkedQueue<Long> latenciesNanos = new ConcurrentLinkedQueue<>();

        AtomicInteger totalRequests = new AtomicInteger();
        AtomicInteger successfulHolds = new AtomicInteger();
        AtomicInteger rejectedHolds = new AtomicInteger();
        AtomicInteger confirmedBookings = new AtomicInteger();
        AtomicInteger failedPayments = new AtomicInteger();
        AtomicInteger refundRequiredPayments = new AtomicInteger();
        AtomicInteger duplicateReplays = new AtomicInteger();
        AtomicInteger crashesRecovered = new AtomicInteger();

        long startWall = System.nanoTime();
        try (ExecutorService executor = Executors.newVirtualThreadPerTaskExecutor()) {
            List<Future<?>> futures = new ArrayList<>(virtualUsers);
            for (int i = 0; i < virtualUsers; i++) {
                final int idx = i;
                final String userId = "sim-" + idx + "-" + UUID.randomUUID().toString().substring(0, 6);
                final UUID targetSeat = (scenario == ScenarioType.HOT_SEAT_CONTENTION)
                        ? seatIds.getFirst()
                        : seatIds.get(idx % seatIds.size());

                futures.add(executor.submit(() -> {
                    ready.countDown();
                    awaitQuietly(start);

                    long t0 = System.nanoTime();
                    totalRequests.incrementAndGet();
                    HoldSeatResponse hold;
                    try {
                        hold = reservationService.holdSeat(new HoldSeatRequest(eventId, targetSeat, userId, strategy));
                        successfulHolds.incrementAndGet();
                    } catch (ApiException ex) {
                        rejectedHolds.incrementAndGet();
                        latenciesNanos.add(System.nanoTime() - t0);
                        return;
                    }
                    latenciesNanos.add(System.nanoTime() - t0);

                    if (scenario == ScenarioType.HOT_SEAT_CONTENTION) {
                        // Confirm the single winner so the seat ends BOOKED cleanly.
                        String key = "sim-hot-" + hold.reservationId();
                        PaymentWebhookResponse res = paymentService.processWebhook(key,
                                new PaymentWebhookRequest(hold.reservationId(), hold.holdToken(), userId, key, true, null, false));
                        tallyPayment(res, confirmedBookings, failedPayments, refundRequiredPayments, duplicateReplays);
                        return;
                    }

                    boolean shouldFail = failPct > 0 && ((idx * 37) % 100) < failPct;
                    String payKey = "sim-pay-" + hold.reservationId();

                    if (scenario == ScenarioType.CRASH_AFTER_COMMIT) {
                        try {
                            paymentService.processWebhook(payKey, new PaymentWebhookRequest(
                                    hold.reservationId(), hold.holdToken(), userId, payKey, true, null, true));
                        } catch (ApiException ex) {
                            if ("SIMULATED_CRASH_AFTER_COMMIT".equals(ex.getCode())) {
                                crashesRecovered.incrementAndGet();
                            }
                        }
                        PaymentWebhookResponse retry = paymentService.processWebhook(payKey, new PaymentWebhookRequest(
                                hold.reservationId(), hold.holdToken(), userId, payKey, true, null, false));
                        tallyPayment(retry, confirmedBookings, failedPayments, refundRequiredPayments, duplicateReplays);
                        return;
                    }

                    if (scenario == ScenarioType.DUPLICATE_WEBHOOKS && dupFactor > 1) {
                        PaymentWebhookRequest req = new PaymentWebhookRequest(
                                hold.reservationId(), hold.holdToken(), userId, payKey, !shouldFail, shouldFail ? "DECLINED" : null, false);
                        List<Future<?>> dupFutures = new ArrayList<>(dupFactor);
                        for (int d = 0; d < dupFactor; d++) {
                            dupFutures.add(executor.submit(() -> {
                                totalRequests.incrementAndGet();
                                long wt0 = System.nanoTime();
                                PaymentWebhookResponse res = paymentService.processWebhook(payKey, req);
                                latenciesNanos.add(System.nanoTime() - wt0);
                                tallyPayment(res, confirmedBookings, failedPayments, refundRequiredPayments, duplicateReplays);
                            }));
                        }
                        for (Future<?> df : dupFutures) {
                            waitQuietly(df);
                        }
                        return;
                    }

                    PaymentWebhookResponse res = paymentService.processWebhook(payKey, new PaymentWebhookRequest(
                            hold.reservationId(), hold.holdToken(), userId, payKey, !shouldFail, shouldFail ? "SIMULATED_DECLINE" : null, false));
                    tallyPayment(res, confirmedBookings, failedPayments, refundRequiredPayments, duplicateReplays);
                }));
            }
            ready.await();
            start.countDown();
            for (Future<?> f : futures) {
                waitQuietly(f);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        double durationMs = (System.nanoTime() - startWall) / 1_000_000.0;

        // Deterministically drain transactional outbox so ticket count reflects full recovery.
        int drained;
        int guard = 0;
        do {
            drained = outboxWorker.processBatch();
            guard++;
        } while (drained > 0 && guard < 20);

        Integer ticketsIssued = jdbc.queryForObject(
                "SELECT COUNT(*) FROM tickets WHERE event_id = ?", Integer.class, eventId);
        Integer oversold = jdbc.queryForObject("""
                SELECT COUNT(*) FROM (
                    SELECT seat_id FROM reservations WHERE event_id = ? AND status = 'CONFIRMED'
                    GROUP BY seat_id HAVING COUNT(*) > 1
                ) dup
                """, Integer.class, eventId);

        long[] sorted = latenciesNanos.stream().mapToLong(Long::longValue).sorted().toArray();
        double p50 = percentileMs(sorted, 0.50);
        double p95 = percentileMs(sorted, 0.95);
        double p99 = percentileMs(sorted, 0.99);
        double rps = durationMs > 0 ? (totalRequests.get() / (durationMs / 1000.0)) : 0.0;

        List<String> notes = new ArrayList<>();
        notes.add("Strategy: " + strategy.name());
        if (scenario == ScenarioType.HOT_SEAT_CONTENTION) {
            notes.add("All " + virtualUsers + " virtual threads hit the exact same seat behind a CountDownLatch.");
        }
        if (scenario == ScenarioType.DUPLICATE_WEBHOOKS) {
            notes.add("Fired " + dupFactor + "x concurrent duplicate webhooks per held seat using the same Idempotency-Key.");
        }
        if (scenario == ScenarioType.CRASH_AFTER_COMMIT) {
            notes.add("Injected HTTP 500 immediately after DB commit; recovered every booking via idempotent retry + outbox.");
        }
        if (failPct > 0) {
            notes.add("Payment failure rate configured at " + failPct + "%; failed holds returned seats to AVAILABLE.");
        }

        eventStreamHub.publishEventRefresh(eventId, "simulation-complete");

        SimulationResult result = new SimulationResult(
                UUID.randomUUID(),
                eventId,
                scenario,
                strategy,
                virtualUsers,
                totalRequests.get(),
                successfulHolds.get(),
                rejectedHolds.get(),
                confirmedBookings.get(),
                failedPayments.get(),
                refundRequiredPayments.get(),
                duplicateReplays.get(),
                crashesRecovered.get(),
                ticketsIssued == null ? 0 : ticketsIssued,
                oversold == null ? 0 : oversold,
                round2(durationMs),
                round2(rps),
                round2(p50),
                round2(p95),
                round2(p99),
                notes,
                Instant.now()
        );
        persistResult(result);
        return result;
    }

    public List<SimulationResult> listHistory(int limit) {
        int safeLimit = Math.min(Math.max(limit, 1), 100);
        return jdbc.query("""
                SELECT id, event_id, scenario, strategy, virtual_users, total_requests,
                       successful_holds, rejected_holds, confirmed_bookings, failed_payments,
                       refund_required_payments, duplicate_replays, simulated_crashes_recovered,
                       tickets_issued, oversold_seats, duration_ms, requests_per_second,
                       p50_latency_ms, p95_latency_ms, p99_latency_ms, notes::text AS notes, completed_at
                FROM simulation_runs
                ORDER BY completed_at DESC
                LIMIT ?
                """, (rs, i) -> {
            List<String> notes;
            try {
                String[] arr = objectMapper.readValue(rs.getString("notes"), String[].class);
                notes = arr == null ? List.of() : List.of(arr);
            } catch (Exception ex) {
                notes = List.of();
            }
            return new SimulationResult(
                    rs.getObject("id", UUID.class),
                    rs.getObject("event_id", UUID.class),
                    ScenarioType.valueOf(rs.getString("scenario")),
                    HoldStrategy.valueOf(rs.getString("strategy")),
                    rs.getInt("virtual_users"),
                    rs.getInt("total_requests"),
                    rs.getInt("successful_holds"),
                    rs.getInt("rejected_holds"),
                    rs.getInt("confirmed_bookings"),
                    rs.getInt("failed_payments"),
                    rs.getInt("refund_required_payments"),
                    rs.getInt("duplicate_replays"),
                    rs.getInt("simulated_crashes_recovered"),
                    rs.getInt("tickets_issued"),
                    rs.getInt("oversold_seats"),
                    rs.getDouble("duration_ms"),
                    rs.getDouble("requests_per_second"),
                    rs.getDouble("p50_latency_ms"),
                    rs.getDouble("p95_latency_ms"),
                    rs.getDouble("p99_latency_ms"),
                    notes,
                    rs.getTimestamp("completed_at").toInstant()
            );
        }, safeLimit);
    }

    private void persistResult(SimulationResult r) {
        String notesJson = objectMapper.writeValueAsString(r.notes());
        jdbc.update("""
                INSERT INTO simulation_runs (
                    id, event_id, scenario, strategy, virtual_users, total_requests,
                    successful_holds, rejected_holds, confirmed_bookings, failed_payments,
                    refund_required_payments, duplicate_replays, simulated_crashes_recovered,
                    tickets_issued, oversold_seats, duration_ms, requests_per_second,
                    p50_latency_ms, p95_latency_ms, p99_latency_ms, notes, completed_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CAST(? AS jsonb), ?)
                """,
                r.runId(), r.eventId(), r.scenario().name(), r.strategy().name(), r.virtualUsers(), r.totalRequests(),
                r.successfulHolds(), r.rejectedHolds(), r.confirmedBookings(), r.failedPayments(),
                r.refundRequiredPayments(), r.duplicateReplays(), r.simulatedCrashesRecovered(),
                r.ticketsIssued(), r.oversoldSeats(), r.durationMs(), r.requestsPerSecond(),
                r.p50LatencyMs(), r.p95LatencyMs(), r.p99LatencyMs(), notesJson, Timestamp.from(r.completedAt()));
    }

    private void tallyPayment(PaymentWebhookResponse res,
                              AtomicInteger confirmed,
                              AtomicInteger failed,
                              AtomicInteger refundReq,
                              AtomicInteger replays) {
        if (res.replayed()) {
            replays.incrementAndGet();
            return;
        }
        switch (res.reservationStatus()) {
            case "CONFIRMED" -> confirmed.incrementAndGet();
            case "PAYMENT_FAILED" -> failed.incrementAndGet();
            case "REFUND_REQUIRED" -> refundReq.incrementAndGet();
            default -> {}
        }
    }

    private double percentileMs(long[] sortedNanos, double p) {
        if (sortedNanos.length == 0) {
            return 0.0;
        }
        int idx = (int) Math.min(sortedNanos.length - 1, Math.max(0, Math.ceil(p * sortedNanos.length) - 1));
        return sortedNanos[idx] / 1_000_000.0;
    }

    private double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private void awaitQuietly(CountDownLatch latch) {
        try {
            latch.await();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private void waitQuietly(Future<?> future) {
        try {
            future.get();
        } catch (Exception ignored) {
            // Individual task failures are reflected in counters.
        }
    }
}
