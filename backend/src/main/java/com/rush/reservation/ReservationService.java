package com.rush.reservation;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.reservation.ReservationDtos.HoldSeatRequest;
import com.rush.reservation.ReservationDtos.HoldSeatResponse;
import com.rush.reservation.ReservationDtos.ReleaseSeatRequest;
import com.rush.reservation.ReservationDtos.ReservationView;
import com.rush.stream.EventStreamHub;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Service
public class ReservationService {

    private final NamedParameterJdbcTemplate jdbc;
    private final TransactionTemplate txTemplate;
    private final RedisSeatGate redisSeatGate;
    private final EventStreamHub eventStreamHub;
    private final RushProperties properties;
    private final Clock clock;

    private final Counter holdSuccessCounter;
    private final Counter holdConflictCounter;
    private final Counter holdExpiredReapedCounter;
    private final Timer holdTimer;

    public ReservationService(NamedParameterJdbcTemplate jdbc,
                              TransactionTemplate txTemplate,
                              RedisSeatGate redisSeatGate,
                              EventStreamHub eventStreamHub,
                              RushProperties properties,
                              Clock clock,
                              MeterRegistry meterRegistry) {
        this.jdbc = jdbc;
        this.txTemplate = txTemplate;
        this.redisSeatGate = redisSeatGate;
        this.eventStreamHub = eventStreamHub;
        this.properties = properties;
        this.clock = clock;

        this.holdSuccessCounter = Counter.builder("rush.hold.success").register(meterRegistry);
        this.holdConflictCounter = Counter.builder("rush.hold.conflict").register(meterRegistry);
        this.holdExpiredReapedCounter = Counter.builder("rush.hold.expired_reaped").register(meterRegistry);
        this.holdTimer = Timer.builder("rush.hold.duration").register(meterRegistry);
    }

    public HoldSeatResponse holdSeat(HoldSeatRequest request) {
        return holdSeat(request, Duration.ofSeconds(properties.hold().ttlSeconds()));
    }

    public HoldSeatResponse holdSeat(HoldSeatRequest request, Duration holdTtl) {
        HoldStrategy strategy = request.strategy() == null ? properties.hold().defaultStrategy() : request.strategy();
        Timer.Sample sample = Timer.start();
        UUID holdToken = UUID.randomUUID();
        boolean acquiredRedisGate = false;
        boolean pgCommitted = false;

        try {
            if (strategy == HoldStrategy.REDIS_GATE_POSTGRES) {
                acquiredRedisGate = redisSeatGate.tryAcquire(request.eventId(), request.seatId(), holdToken, holdTtl);
                if (!acquiredRedisGate) {
                    throw ApiException.conflict("SEAT_UNAVAILABLE", "Seat is currently held (shed at Redis gate)");
                }
            }

            HoldSeatResponse response = txTemplate.execute(status ->
                    executeHoldInTransaction(request, strategy, holdToken, holdTtl));
            pgCommitted = true;

            holdSuccessCounter.increment();
            if (response != null) {
                eventStreamHub.publishSeatUpdate(response.eventId(), response.seatId(), "HELD", response.expiresAt());
            }
            return response;
        } catch (RuntimeException ex) {
            if (acquiredRedisGate && !pgCommitted) {
                // Only release if PostgreSQL did not commit this holdToken.
                redisSeatGate.release(request.eventId(), request.seatId(), holdToken);
            }
            if (ex instanceof ApiException api && "SEAT_UNAVAILABLE".equals(api.getCode())) {
                holdConflictCounter.increment();
            }
            throw ex;
        } finally {
            sample.stop(holdTimer);
        }
    }

    private HoldSeatResponse executeHoldInTransaction(HoldSeatRequest request,
                                                      HoldStrategy strategy,
                                                      UUID holdToken,
                                                      Duration holdTtl) {
        UUID eventId = request.eventId();
        UUID seatId = request.seatId();
        String userId = request.userId();

        // Serialize concurrent holds for the SAME (event, user) only, preventing cap bypass with zero cross-user lock contention.
        jdbc.queryForObject(
                "SELECT pg_advisory_xact_lock(hashtext(:lockKey))::text",
                new MapSqlParameterSource("lockKey", eventId + ":" + userId),
                String.class
        );

        EventPolicy eventPolicy = jdbc.query(
                "SELECT max_seats_per_user, status FROM events WHERE id = :eventId",
                new MapSqlParameterSource("eventId", eventId),
                (rs, i) -> new EventPolicy(rs.getInt("max_seats_per_user"), rs.getString("status"))
        ).stream().findFirst()
                .orElseThrow(() -> ApiException.notFound("EVENT_NOT_FOUND", "Event not found: " + eventId));

        if (!"LIVE".equals(eventPolicy.status())) {
            throw ApiException.conflict("EVENT_NOT_LIVE", "Event is not currently open for bookings (status=" + eventPolicy.status() + ")");
        }

        int effectiveCap = Math.min(eventPolicy.maxSeatsPerUser(), properties.hold().maxPerUser());
        Integer activeUserCount = jdbc.queryForObject("""
                SELECT
                    (SELECT COUNT(*) FROM seats
                     WHERE event_id = :eventId AND held_by = :userId AND status = 'HELD' AND held_until >= now())
                  + (SELECT COUNT(*) FROM reservations
                     WHERE event_id = :eventId AND user_id = :userId AND status = 'CONFIRMED')
                """,
                new MapSqlParameterSource().addValue("eventId", eventId).addValue("userId", userId),
                Integer.class
        );
        if (activeUserCount != null && activeUserCount >= effectiveCap) {
            throw ApiException.tooManyRequests(
                    "USER_SEAT_LIMIT_REACHED",
                    "Maximum seats per user (" + effectiveCap + ") already held or booked for this event"
            );
        }

        // Derive hold expiry from PostgreSQL's transaction clock so held_until / expires_at
        // always align with DB-side expiry comparisons even under app/DB clock skew.
        Timestamp dbExpiresAt = jdbc.queryForObject(
                "SELECT now() + (:ttlMillis * interval '1 millisecond')",
                new MapSqlParameterSource("ttlMillis", Math.max(1L, holdTtl.toMillis())),
                Timestamp.class
        );
        Instant expiresAt = dbExpiresAt != null ? dbExpiresAt.toInstant() : Instant.now(clock).plus(holdTtl);
        SeatClaim claimed = switch (strategy) {
            case POSTGRES_PESSIMISTIC -> claimWithPessimisticLock(eventId, seatId, userId, holdToken, expiresAt);
            case POSTGRES_CONDITIONAL, REDIS_GATE_POSTGRES -> claimWithConditionalUpdate(eventId, seatId, userId, holdToken, expiresAt);
        };

        // Mark any previously expired HELD reservation for this seat as EXPIRED cleanly.
        jdbc.update("""
                UPDATE reservations
                SET status = 'EXPIRED',
                    released_at = now(),
                    updated_at = now()
                WHERE seat_id = :seatId
                  AND status = 'HELD'
                  AND expires_at < now()
                """, new MapSqlParameterSource("seatId", seatId));

        UUID reservationId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO reservations (id, event_id, seat_id, user_id, hold_token, status, price_cents, strategy, expires_at)
                VALUES (:id, :eventId, :seatId, :userId, :holdToken, 'HELD', :priceCents, :strategy, :expiresAt)
                """, new MapSqlParameterSource()
                .addValue("id", reservationId)
                .addValue("eventId", eventId)
                .addValue("seatId", seatId)
                .addValue("userId", userId)
                .addValue("holdToken", holdToken)
                .addValue("priceCents", claimed.priceCents())
                .addValue("strategy", strategy.name())
                .addValue("expiresAt", Timestamp.from(expiresAt)));

        return new HoldSeatResponse(
                reservationId,
                eventId,
                seatId,
                claimed.seatCode(),
                userId,
                holdToken,
                "HELD",
                claimed.priceCents(),
                strategy.name(),
                expiresAt
        );
    }

    private SeatClaim claimWithConditionalUpdate(UUID eventId, UUID seatId, String userId, UUID holdToken, Instant expiresAt) {
        // Single SQL round-trip distinguishes 201 (claimed), 409 (seat exists but unavailable), and 404 (not found).
        String sql = """
                WITH target AS (
                    SELECT id
                    FROM seats
                    WHERE id = :seatId AND event_id = :eventId
                ),
                claimed AS (
                    UPDATE seats s
                    SET status = 'HELD',
                        hold_token = :holdToken,
                        held_by = :userId,
                        held_until = :expiresAt,
                        version = s.version + 1,
                        updated_at = now()
                    FROM target t
                    WHERE s.id = t.id
                      AND (s.status = 'AVAILABLE' OR (s.status = 'HELD' AND s.held_until < now()))
                    RETURNING s.seat_code, s.price_cents
                )
                SELECT
                    (SELECT COUNT(*) FROM target) AS found,
                    (SELECT seat_code FROM claimed) AS seat_code,
                    (SELECT price_cents FROM claimed) AS price_cents
                """;
        ConditionalOutcome outcome = jdbc.queryForObject(sql, new MapSqlParameterSource()
                .addValue("seatId", seatId)
                .addValue("eventId", eventId)
                .addValue("holdToken", holdToken)
                .addValue("userId", userId)
                .addValue("expiresAt", Timestamp.from(expiresAt)), (rs, i) -> new ConditionalOutcome(
                rs.getInt("found"),
                rs.getString("seat_code"),
                rs.getObject("price_cents", Integer.class)
        ));
        if (outcome == null || outcome.found() == 0) {
            throw ApiException.notFound("SEAT_NOT_FOUND", "Seat not found for event");
        }
        if (outcome.seatCode() == null) {
            throw ApiException.conflict("SEAT_UNAVAILABLE", "Seat is already held or booked");
        }
        return new SeatClaim(outcome.seatCode(), outcome.priceCents());
    }

    private SeatClaim claimWithPessimisticLock(UUID eventId, UUID seatId, String userId, UUID holdToken, Instant expiresAt) {
        String selectSql = """
                SELECT seat_code, price_cents,
                       (status = 'AVAILABLE' OR (status = 'HELD' AND held_until < now())) AS available
                FROM seats
                WHERE id = :seatId AND event_id = :eventId
                FOR UPDATE
                """;
        List<LockedSeatRow> rows = jdbc.query(selectSql, new MapSqlParameterSource()
                .addValue("seatId", seatId)
                .addValue("eventId", eventId), (rs, i) -> new LockedSeatRow(
                rs.getString("seat_code"),
                rs.getInt("price_cents"),
                rs.getBoolean("available")
        ));
        if (rows.isEmpty()) {
            throw ApiException.notFound("SEAT_NOT_FOUND", "Seat not found for event");
        }
        LockedSeatRow seat = rows.getFirst();
        if (!seat.available()) {
            throw ApiException.conflict("SEAT_UNAVAILABLE", "Seat is already held or booked");
        }

        jdbc.update("""
                UPDATE seats
                SET status = 'HELD',
                    hold_token = :holdToken,
                    held_by = :userId,
                    held_until = :expiresAt,
                    version = version + 1,
                    updated_at = now()
                WHERE id = :seatId
                """, new MapSqlParameterSource()
                .addValue("seatId", seatId)
                .addValue("holdToken", holdToken)
                .addValue("userId", userId)
                .addValue("expiresAt", Timestamp.from(expiresAt)));

        return new SeatClaim(seat.seatCode(), seat.priceCents());
    }

    public ReservationView releaseHold(UUID reservationId, ReleaseSeatRequest request) {
        ReleaseOutcome outcome = txTemplate.execute(status -> {
            List<SeatTarget> rows = jdbc.query("""
                    SELECT event_id, seat_id, user_id, hold_token, status
                    FROM reservations
                    WHERE id = :reservationId
                    FOR UPDATE
                    """, new MapSqlParameterSource("reservationId", reservationId), (rs, i) -> new SeatTarget(
                    rs.getObject("event_id", UUID.class),
                    rs.getObject("seat_id", UUID.class),
                    rs.getString("user_id"),
                    rs.getObject("hold_token", UUID.class),
                    rs.getString("status")
            ));
            if (rows.isEmpty()) {
                throw ApiException.notFound("RESERVATION_NOT_FOUND", "Reservation not found: " + reservationId);
            }
            SeatTarget res = rows.getFirst();
            if (!res.userId().equals(request.userId()) || !res.holdToken().equals(request.holdToken())) {
                throw ApiException.conflict("HOLD_TOKEN_MISMATCH", "Hold token or user does not match reservation");
            }
            if (!"HELD".equals(res.status())) {
                throw ApiException.conflict("INVALID_RESERVATION_STATE", "Reservation cannot be released from state " + res.status());
            }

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

            jdbc.update("""
                    UPDATE reservations
                    SET status = 'RELEASED',
                        released_at = now(),
                        updated_at = now()
                    WHERE id = :reservationId
                      AND status = 'HELD'
                    """, new MapSqlParameterSource("reservationId", reservationId));

            ReservationView view = findReservationByIdInternal(reservationId).orElseThrow();
            return new ReleaseOutcome(view, res.eventId(), res.seatId(), res.holdToken(), releasedRows == 1);
        });
        // Release Redis gate and emit SSE only after PostgreSQL commits and only when this hold owned the seat.
        if (outcome != null && outcome.seatStateChanged()) {
            redisSeatGate.release(outcome.eventId(), outcome.seatId(), outcome.holdToken());
            eventStreamHub.publishSeatUpdate(outcome.eventId(), outcome.seatId(), "AVAILABLE", null);
        }
        return outcome == null ? null : outcome.view();
    }

    /**
     * Safely releases expired HELD seats using FOR UPDATE SKIP LOCKED so multiple app instances
     * never fight over the same expired rows and never clobber a freshly acquired hold.
     */
    public int reapExpiredHolds(int batchSize) {
        List<SeatTarget> reapedSeats = txTemplate.execute(status -> {
            List<SeatTarget> expired = jdbc.query("""
                    SELECT event_id, id AS seat_id, held_by AS user_id, hold_token, status
                    FROM seats
                    WHERE status = 'HELD'
                      AND held_until < now()
                    ORDER BY held_until ASC
                    LIMIT :batchSize
                    FOR UPDATE SKIP LOCKED
                    """, new MapSqlParameterSource("batchSize", batchSize), (rs, i) -> new SeatTarget(
                    rs.getObject("event_id", UUID.class),
                    rs.getObject("seat_id", UUID.class),
                    rs.getString("user_id"),
                    rs.getObject("hold_token", UUID.class),
                    rs.getString("status")
            ));

            List<SeatTarget> changed = new java.util.ArrayList<>(expired.size());
            for (SeatTarget seat : expired) {
                int updated = jdbc.update("""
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
                          AND held_until < now()
                        """, new MapSqlParameterSource()
                        .addValue("seatId", seat.seatId())
                        .addValue("holdToken", seat.holdToken()));

                jdbc.update("""
                        UPDATE reservations
                        SET status = 'EXPIRED',
                            released_at = now(),
                            updated_at = now()
                        WHERE hold_token = :holdToken
                          AND status = 'HELD'
                        """, new MapSqlParameterSource("holdToken", seat.holdToken()));

                if (updated == 1) {
                    changed.add(seat);
                }
            }
            return changed;
        });

        int count = reapedSeats == null ? 0 : reapedSeats.size();
        if (count > 0) {
            holdExpiredReapedCounter.increment(count);
            // Release Redis gates and emit SSE only after PostgreSQL commit succeeds.
            for (SeatTarget seat : reapedSeats) {
                redisSeatGate.release(seat.eventId(), seat.seatId(), seat.holdToken());
                eventStreamHub.publishSeatUpdate(seat.eventId(), seat.seatId(), "AVAILABLE", null);
            }
        }
        return count;
    }

    public Optional<ReservationView> findReservationById(UUID reservationId) {
        return findReservationByIdInternal(reservationId);
    }

    private Optional<ReservationView> findReservationByIdInternal(UUID reservationId) {
        String sql = """
                SELECT r.id, r.event_id, r.seat_id, s.seat_code, r.user_id, r.status,
                       r.price_cents, r.strategy, r.expires_at, r.confirmed_at, r.released_at, r.created_at
                FROM reservations r
                JOIN seats s ON s.id = r.seat_id
                WHERE r.id = :reservationId
                """;
        return jdbc.query(sql, new MapSqlParameterSource("reservationId", reservationId), (rs, i) -> new ReservationView(
                rs.getObject("id", UUID.class),
                rs.getObject("event_id", UUID.class),
                rs.getObject("seat_id", UUID.class),
                rs.getString("seat_code"),
                rs.getString("user_id"),
                rs.getString("status"),
                rs.getInt("price_cents"),
                rs.getString("strategy"),
                toInstant(rs.getTimestamp("expires_at")),
                toInstant(rs.getTimestamp("confirmed_at")),
                toInstant(rs.getTimestamp("released_at")),
                toInstant(rs.getTimestamp("created_at"))
        )).stream().findFirst();
    }

    private Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }

    private record ConditionalOutcome(int found, String seatCode, Integer priceCents) {}

    private record SeatClaim(String seatCode, int priceCents) {}

    private record LockedSeatRow(String seatCode, int priceCents, boolean available) {}

    private record ReleaseOutcome(ReservationView view, UUID eventId, UUID seatId, UUID holdToken, boolean seatStateChanged) {}

    private record EventPolicy(int maxSeatsPerUser, String status) {}

    private record SeatTarget(UUID eventId, UUID seatId, String userId, UUID holdToken, String status) {}
}
