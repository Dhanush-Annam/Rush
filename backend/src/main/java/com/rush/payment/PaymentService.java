package com.rush.payment;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.outbox.OutboxRepository;
import com.rush.payment.PaymentDtos.PaymentWebhookRequest;
import com.rush.payment.PaymentDtos.PaymentWebhookResponse;
import com.rush.reservation.IdempotencyService;
import com.rush.reservation.IdempotencyService.ClaimResult;
import com.rush.reservation.RedisSeatGate;
import com.rush.stream.EventStreamHub;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

@Service
public class PaymentService {

    private static final String IDEMPOTENCY_SCOPE = "payment_webhook";

    private final NamedParameterJdbcTemplate jdbc;
    private final TransactionTemplate txTemplate;
    private final IdempotencyService idempotencyService;
    private final OutboxRepository outboxRepository;
    private final RedisSeatGate redisSeatGate;
    private final EventStreamHub eventStreamHub;
    private final RushProperties properties;
    private final Clock clock;

    private final Counter confirmedCounter;
    private final Counter failedCounter;
    private final Counter refundRequiredCounter;
    private final Timer confirmTimer;

    public PaymentService(NamedParameterJdbcTemplate jdbc,
                          TransactionTemplate txTemplate,
                          IdempotencyService idempotencyService,
                          OutboxRepository outboxRepository,
                          RedisSeatGate redisSeatGate,
                          EventStreamHub eventStreamHub,
                          RushProperties properties,
                          Clock clock,
                          MeterRegistry meterRegistry) {
        this.jdbc = jdbc;
        this.txTemplate = txTemplate;
        this.idempotencyService = idempotencyService;
        this.outboxRepository = outboxRepository;
        this.redisSeatGate = redisSeatGate;
        this.eventStreamHub = eventStreamHub;
        this.properties = properties;
        this.clock = clock;

        this.confirmedCounter = Counter.builder("rush.confirm.succeeded").register(meterRegistry);
        this.failedCounter = Counter.builder("rush.confirm.failed").register(meterRegistry);
        this.refundRequiredCounter = Counter.builder("rush.confirm.refund_required").register(meterRegistry);
        this.confirmTimer = Timer.builder("rush.confirm.duration").register(meterRegistry);
    }

    public PaymentWebhookResponse processWebhook(String idempotencyKey, PaymentWebhookRequest request) {
        if (request.crashAfterCommit() && !properties.chaos().enabled()) {
            throw ApiException.forbidden("CHAOS_DISABLED", "Fault injection flags are disabled in this environment");
        }

        String effectiveKey = (idempotencyKey == null || idempotencyKey.isBlank())
                ? request.providerPaymentId()
                : idempotencyKey.trim();

        Timer.Sample sample = Timer.start();
        try {
            WebhookOutcome outcome = txTemplate.execute(status ->
                    executeWebhookTransaction(effectiveKey, request));

            // Perform Redis gate release, metric updates, and SSE publication ONLY after PostgreSQL
            // commits successfully and ONLY when this transaction actually changed the owned seat.
            if (outcome != null && !outcome.response().replayed()) {
                if ("SUCCEEDED".equals(outcome.paymentStatus())) {
                    confirmedCounter.increment();
                } else if ("FAILED".equals(outcome.paymentStatus())) {
                    failedCounter.increment();
                } else if ("REFUND_REQUIRED".equals(outcome.paymentStatus())) {
                    refundRequiredCounter.increment();
                }

                if (outcome.eventId() != null && outcome.seatStateChanged()) {
                    redisSeatGate.release(outcome.eventId(), outcome.seatId(), outcome.holdToken());
                    if ("CONFIRMED".equals(outcome.response().reservationStatus())) {
                        eventStreamHub.publishSeatUpdate(outcome.eventId(), outcome.seatId(), "BOOKED", null);
                    } else if ("PAYMENT_FAILED".equals(outcome.response().reservationStatus())) {
                        eventStreamHub.publishSeatUpdate(outcome.eventId(), outcome.seatId(), "AVAILABLE", null);
                    }
                }
            }

            // Fault injection: real post-commit crash boundary.
            // DB transaction (seat BOOKED + reservation CONFIRMED + payment + outbox event) is ALREADY durably committed.
            if (request.crashAfterCommit()) {
                throw ApiException.internalError(
                        "SIMULATED_CRASH_AFTER_COMMIT",
                        "Simulated process crash after database commit; retry with the same Idempotency-Key to recover"
                );
            }
            return outcome == null ? null : outcome.response();
        } finally {
            sample.stop(confirmTimer);
        }
    }

    private WebhookOutcome executeWebhookTransaction(String idempotencyKey, PaymentWebhookRequest request) {
        ClaimResult<PaymentWebhookResponse> claim = idempotencyService.claim(
                IDEMPOTENCY_SCOPE,
                idempotencyKey,
                new PaymentFingerprint(
                        request.reservationId(),
                        request.holdToken(),
                        request.userId(),
                        request.providerPaymentId(),
                        request.succeed(),
                        request.failureReason()
                ),
                PaymentWebhookResponse.class
        );
        if (!claim.owner()) {
            PaymentWebhookResponse cached = claim.cachedResponse().orElseThrow();
            return new WebhookOutcome(null, null, null, false, null, new PaymentWebhookResponse(
                    cached.paymentId(),
                    cached.reservationId(),
                    cached.providerPaymentId(),
                    cached.paymentStatus(),
                    cached.reservationStatus(),
                    true,
                    cached.processedAt()
            ));
        }

        // Serialize concurrent requests sharing the same providerPaymentId even when they use
        // different Idempotency-Keys, avoiding unique-constraint 500s and yielding a clean replay.
        // Uses 64-bit hashtextextended with a dedicated namespace prefix distinct from hold locks.
        jdbc.queryForObject(
                "SELECT pg_advisory_xact_lock(hashtextextended('rush:provider_payment:' || :providerPaymentId, 0))::text",
                new MapSqlParameterSource("providerPaymentId", request.providerPaymentId()),
                String.class
        );

        // Secondary uniqueness guard if a caller sent a new Idempotency-Key for the same providerPaymentId.
        List<ExistingPayment> existing = jdbc.query("""
                SELECT p.id, p.reservation_id, p.provider_payment_id, p.status AS payment_status,
                       p.failure_reason, r.status AS reservation_status, r.user_id, r.hold_token, p.created_at
                FROM payments p
                JOIN reservations r ON r.id = p.reservation_id
                WHERE p.provider_payment_id = :providerPaymentId
                """, new MapSqlParameterSource("providerPaymentId", request.providerPaymentId()), (rs, i) ->
                new ExistingPayment(
                        rs.getObject("id", UUID.class),
                        rs.getObject("reservation_id", UUID.class),
                        rs.getString("provider_payment_id"),
                        rs.getString("payment_status"),
                        rs.getString("failure_reason"),
                        rs.getString("reservation_status"),
                        rs.getString("user_id"),
                        rs.getObject("hold_token", UUID.class),
                        rs.getTimestamp("created_at").toInstant()
                ));
        if (!existing.isEmpty()) {
            ExistingPayment p = existing.getFirst();
            boolean sameOwnerAndRes = p.reservationId().equals(request.reservationId())
                    && p.userId().equals(request.userId())
                    && p.holdToken().equals(request.holdToken());
            boolean sameOutcome = request.succeed()
                    ? ("SUCCEEDED".equals(p.paymentStatus()) || "REFUND_REQUIRED".equals(p.paymentStatus()) || "REFUNDED".equals(p.paymentStatus()))
                    && (request.failureReason() == null || request.failureReason().isBlank())
                    : "FAILED".equals(p.paymentStatus())
                    && Objects.equals(normalizeFailureReason(p.failureReason()), normalizeFailureReason(request.failureReason()));
            if (!sameOwnerAndRes || !sameOutcome) {
                throw ApiException.unprocessable(
                        "IDEMPOTENCY_KEY_REUSED",
                        "Provider payment ID was already used with different reservation, outcome, or failure reason"
                );
            }
            PaymentWebhookResponse replay = new PaymentWebhookResponse(
                    p.id(), p.reservationId(), p.providerPaymentId(), p.paymentStatus(), p.reservationStatus(), true, p.createdAt()
            );
            idempotencyService.complete(IDEMPOTENCY_SCOPE, idempotencyKey, 200, replay);
            return new WebhookOutcome(null, null, null, false, null, replay);
        }

        ReservationRow res = jdbc.query("""
                SELECT r.id, r.event_id, r.seat_id, s.seat_code, r.user_id, r.hold_token, r.status, r.price_cents
                FROM reservations r
                JOIN seats s ON s.id = r.seat_id
                WHERE r.id = :reservationId
                FOR UPDATE OF r
                """, new MapSqlParameterSource("reservationId", request.reservationId()), (rs, i) ->
                new ReservationRow(
                        rs.getObject("id", UUID.class),
                        rs.getObject("event_id", UUID.class),
                        rs.getObject("seat_id", UUID.class),
                        rs.getString("seat_code"),
                        rs.getString("user_id"),
                        rs.getObject("hold_token", UUID.class),
                        rs.getString("status"),
                        rs.getInt("price_cents")
                )).stream().findFirst()
                .orElseThrow(() -> ApiException.notFound("RESERVATION_NOT_FOUND", "Reservation not found: " + request.reservationId()));

        if (!res.userId().equals(request.userId()) || !res.holdToken().equals(request.holdToken())) {
            throw ApiException.conflict("HOLD_TOKEN_MISMATCH", "Hold token or user does not match reservation");
        }

        UUID paymentId = UUID.randomUUID();
        Instant now = Instant.now(clock);
        int maxAttempts = properties.outbox().maxAttempts();
        PaymentWebhookResponse response;
        String paymentStatus;
        boolean seatStateChanged = false;

        if (!request.succeed()) {
            if (!"HELD".equals(res.status())) {
                throw ApiException.conflict(
                        "INVALID_RESERVATION_STATE",
                        "Cannot record payment failure for reservation in state " + res.status()
                );
            }
            // Payment failed: release the seat ONLY if our fencing token still owns it.
            jdbc.update("""
                    INSERT INTO payments (id, reservation_id, provider_payment_id, amount_cents, status, failure_reason)
                    VALUES (:id, :reservationId, :providerPaymentId, :amountCents, 'FAILED', :reason)
                    """, new MapSqlParameterSource()
                    .addValue("id", paymentId)
                    .addValue("reservationId", res.id())
                    .addValue("providerPaymentId", request.providerPaymentId())
                    .addValue("amountCents", res.priceCents())
                    .addValue("reason", normalizeFailureReason(request.failureReason())));

            int releasedRows = jdbc.update("""
                    UPDATE seats
                    SET status = 'AVAILABLE',
                        hold_token = NULL,
                        held_by = NULL,
                        held_until = NULL,
                        version = version + 1,
                        updated_at = now()
                    WHERE id = :seatId
                      AND status = 'HELD'
                      AND hold_token = :holdToken
                    """, new MapSqlParameterSource()
                    .addValue("seatId", res.seatId())
                    .addValue("holdToken", res.holdToken()));
            seatStateChanged = releasedRows == 1;

            jdbc.update("""
                    UPDATE reservations
                    SET status = 'PAYMENT_FAILED',
                        released_at = now(),
                        updated_at = now()
                    WHERE id = :reservationId
                      AND status = 'HELD'
                    """, new MapSqlParameterSource("reservationId", res.id()));

            outboxRepository.enqueue(
                    "PAYMENT_FAILED",
                    "RESERVATION",
                    res.id(),
                    Map.of(
                            "reservationId", res.id().toString(),
                            "eventId", res.eventId().toString(),
                            "seatId", res.seatId().toString(),
                            "userId", res.userId(),
                            "providerPaymentId", request.providerPaymentId()
                    ),
                    maxAttempts
            );

            paymentStatus = "FAILED";
            response = new PaymentWebhookResponse(paymentId, res.id(), request.providerPaymentId(), paymentStatus, "PAYMENT_FAILED", false, now);
        } else {
            // Payment succeeded: attempt atomic compare-and-swap HELD -> BOOKED guarded by hold_token AND held_until >= now().
            int bookedRows = jdbc.update("""
                    UPDATE seats
                    SET status = 'BOOKED',
                        hold_token = NULL,
                        held_by = NULL,
                        held_until = NULL,
                        version = version + 1,
                        updated_at = now()
                    WHERE id = :seatId
                      AND status = 'HELD'
                      AND hold_token = :holdToken
                      AND held_by = :userId
                      AND held_until >= now()
                    """, new MapSqlParameterSource()
                    .addValue("seatId", res.seatId())
                    .addValue("holdToken", res.holdToken())
                    .addValue("userId", res.userId()));

            if (bookedRows == 1) {
                seatStateChanged = true;
                jdbc.update("""
                        UPDATE reservations
                        SET status = 'CONFIRMED',
                            confirmed_at = now(),
                            updated_at = now()
                        WHERE id = :reservationId
                        """, new MapSqlParameterSource("reservationId", res.id()));

                jdbc.update("""
                        INSERT INTO payments (id, reservation_id, provider_payment_id, amount_cents, status)
                        VALUES (:id, :reservationId, :providerPaymentId, :amountCents, 'SUCCEEDED')
                        """, new MapSqlParameterSource()
                        .addValue("id", paymentId)
                        .addValue("reservationId", res.id())
                        .addValue("providerPaymentId", request.providerPaymentId())
                        .addValue("amountCents", res.priceCents()));

                outboxRepository.enqueue(
                        "RESERVATION_CONFIRMED",
                        "RESERVATION",
                        res.id(),
                        Map.of(
                                "reservationId", res.id().toString(),
                                "eventId", res.eventId().toString(),
                                "seatId", res.seatId().toString(),
                                "seatCode", res.seatCode(),
                                "userId", res.userId(),
                                "providerPaymentId", request.providerPaymentId()
                        ),
                        maxAttempts
                );

                paymentStatus = "SUCCEEDED";
                response = new PaymentWebhookResponse(paymentId, res.id(), request.providerPaymentId(), paymentStatus, "CONFIRMED", false, now);
            } else {
                // Late-payment / expired-hold / already-confirmed race! Never oversell or emit a
                // contradictory reservation status: record REFUND_REQUIRED + compensating outbox event.
                String refundReason = "CONFIRMED".equals(res.status())
                        ? "RESERVATION_ALREADY_CONFIRMED"
                        : "HOLD_EXPIRED_BEFORE_CONFIRM";
                jdbc.update("""
                        INSERT INTO payments (id, reservation_id, provider_payment_id, amount_cents, status, failure_reason)
                        VALUES (:id, :reservationId, :providerPaymentId, :amountCents, 'REFUND_REQUIRED', :reason)
                        """, new MapSqlParameterSource()
                        .addValue("id", paymentId)
                        .addValue("reservationId", res.id())
                        .addValue("providerPaymentId", request.providerPaymentId())
                        .addValue("amountCents", res.priceCents())
                        .addValue("reason", refundReason));

                int updatedRes = jdbc.update("""
                        UPDATE reservations
                        SET status = 'REFUND_REQUIRED',
                            released_at = COALESCE(released_at, now()),
                            updated_at = now()
                        WHERE id = :reservationId
                          AND status IN ('HELD', 'EXPIRED')
                        """, new MapSqlParameterSource("reservationId", res.id()));
                String resultingReservationStatus = updatedRes == 1 ? "REFUND_REQUIRED" : res.status();

                outboxRepository.enqueue(
                        "PAYMENT_REFUND_REQUESTED",
                        "PAYMENT",
                        paymentId,
                        Map.of(
                                "paymentId", paymentId.toString(),
                                "reservationId", res.id().toString(),
                                "eventId", res.eventId().toString(),
                                "seatId", res.seatId().toString(),
                                "userId", res.userId(),
                                "providerPaymentId", request.providerPaymentId(),
                                "reason", refundReason
                        ),
                        maxAttempts
                );

                paymentStatus = "REFUND_REQUIRED";
                response = new PaymentWebhookResponse(paymentId, res.id(), request.providerPaymentId(), paymentStatus, resultingReservationStatus, false, now);
            }
        }

        idempotencyService.complete(IDEMPOTENCY_SCOPE, idempotencyKey, 200, response);
        return new WebhookOutcome(res.eventId(), res.seatId(), res.holdToken(), seatStateChanged, paymentStatus, response);
    }

    private static String normalizeFailureReason(String raw) {
        return (raw == null || raw.isBlank()) ? "DECLINED" : raw.trim();
    }

    private record WebhookOutcome(
            UUID eventId,
            UUID seatId,
            UUID holdToken,
            boolean seatStateChanged,
            String paymentStatus,
            PaymentWebhookResponse response
    ) {}

    private record PaymentFingerprint(
            UUID reservationId,
            UUID holdToken,
            String userId,
            String providerPaymentId,
            boolean succeed,
            String failureReason
    ) {}

    private record ExistingPayment(
            UUID id,
            UUID reservationId,
            String providerPaymentId,
            String paymentStatus,
            String failureReason,
            String reservationStatus,
            String userId,
            UUID holdToken,
            Instant createdAt
    ) {}

    private record ReservationRow(
            UUID id,
            UUID eventId,
            UUID seatId,
            String seatCode,
            String userId,
            UUID holdToken,
            String status,
            int priceCents
    ) {}
}
