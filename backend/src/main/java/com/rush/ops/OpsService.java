package com.rush.ops;

import com.rush.common.ApiException;
import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.HikariPoolMXBean;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.data.redis.connection.RedisConnectionCommands;
import org.springframework.data.redis.core.RedisCallback;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;

import javax.sql.DataSource;
import java.lang.management.ManagementFactory;
import java.lang.management.MemoryMXBean;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Service
public class OpsService {

    private final NamedParameterJdbcTemplate jdbc;
    private final DataSource dataSource;
    private final StringRedisTemplate redis;
    private final boolean virtualThreadsEnabled;

    public OpsService(
            NamedParameterJdbcTemplate jdbc,
            DataSource dataSource,
            StringRedisTemplate redis,
            @Value("${spring.threads.virtual.enabled:false}") boolean virtualThreadsEnabled
    ) {
        this.jdbc = jdbc;
        this.dataSource = dataSource;
        this.redis = redis;
        this.virtualThreadsEnabled = virtualThreadsEnabled;
    }

    public record OutboxEventView(
            long id,
            String eventType,
            String aggregateType,
            UUID aggregateId,
            String status,
            int attempts,
            int maxAttempts,
            String lastError,
            String payload,
            Instant createdAt,
            Instant publishedAt
    ) {}

    public record PaymentLedgerView(
            UUID id,
            UUID reservationId,
            UUID eventId,
            String seatCode,
            String userId,
            String providerPaymentId,
            int amountCents,
            String status,
            String failureReason,
            Instant createdAt
    ) {}

    public record IdempotencyLedgerView(
            String scope,
            String idempotencyKey,
            String requestHashPrefix,
            String status,
            Integer responseStatus,
            Instant createdAt
    ) {}

    public record ReservationLedgerView(
            UUID id,
            UUID eventId,
            String seatCode,
            String userId,
            String status,
            int priceCents,
            String strategy,
            Instant expiresAt,
            Instant confirmedAt,
            Instant releasedAt,
            Instant createdAt
    ) {}

    public record SystemHealthSnapshot(
            String postgresVersion,
            boolean redisUp,
            double redisPingMs,
            int hikariActive,
            int hikariIdle,
            int hikariPending,
            int hikariMax,
            long heapUsedMb,
            long heapMaxMb,
            int totalReservations,
            int totalPayments,
            int totalTickets,
            int pendingOutbox,
            int failedOutbox,
            int idempotencyEntries,
            String javaVersion,
            boolean virtualThreadsEnabled,
            Instant timestamp
    ) {}

    public List<OutboxEventView> listOutbox(String statusFilter, int limit) {
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        boolean hasFilter = statusFilter != null && !statusFilter.isBlank() && !"ALL".equalsIgnoreCase(statusFilter);
        String sql = hasFilter ? """
                SELECT id, event_type, aggregate_type, aggregate_id, status, attempts, max_attempts,
                       last_error, payload::text AS payload, created_at, published_at
                FROM outbox_events
                WHERE status = :status
                ORDER BY id DESC
                LIMIT :limit
                """ : """
                SELECT id, event_type, aggregate_type, aggregate_id, status, attempts, max_attempts,
                       last_error, payload::text AS payload, created_at, published_at
                FROM outbox_events
                ORDER BY id DESC
                LIMIT :limit
                """;
        MapSqlParameterSource params = new MapSqlParameterSource("limit", safeLimit);
        if (hasFilter) {
            params.addValue("status", statusFilter.toUpperCase());
        }
        return jdbc.query(sql, params, (rs, i) -> new OutboxEventView(
                rs.getLong("id"),
                rs.getString("event_type"),
                rs.getString("aggregate_type"),
                rs.getObject("aggregate_id", UUID.class),
                rs.getString("status"),
                rs.getInt("attempts"),
                rs.getInt("max_attempts"),
                rs.getString("last_error"),
                rs.getString("payload"),
                toInstant(rs.getTimestamp("created_at")),
                toInstant(rs.getTimestamp("published_at"))
        ));
    }

    public void replayOutboxEvent(long id) {
        int updated = jdbc.update("""
                UPDATE outbox_events
                SET status = 'PENDING',
                    attempts = 0,
                    next_attempt_at = now(),
                    last_error = NULL
                WHERE id = :id
                  AND status IN ('FAILED', 'PENDING')
                """, new MapSqlParameterSource("id", id));
        if (updated == 0) {
            throw ApiException.notFound("OUTBOX_NOT_REPLAYABLE", "Outbox event not found or already published: " + id);
        }
    }

    public List<PaymentLedgerView> listPayments(UUID eventId, int limit) {
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        String sql = eventId != null ? """
                SELECT p.id, p.reservation_id, r.event_id, s.seat_code, r.user_id, p.provider_payment_id,
                       p.amount_cents, p.status, p.failure_reason, p.created_at
                FROM payments p
                JOIN reservations r ON r.id = p.reservation_id
                JOIN seats s ON s.id = r.seat_id
                WHERE r.event_id = :eventId
                ORDER BY p.created_at DESC
                LIMIT :limit
                """ : """
                SELECT p.id, p.reservation_id, r.event_id, s.seat_code, r.user_id, p.provider_payment_id,
                       p.amount_cents, p.status, p.failure_reason, p.created_at
                FROM payments p
                JOIN reservations r ON r.id = p.reservation_id
                JOIN seats s ON s.id = r.seat_id
                ORDER BY p.created_at DESC
                LIMIT :limit
                """;
        MapSqlParameterSource params = new MapSqlParameterSource("limit", safeLimit);
        if (eventId != null) {
            params.addValue("eventId", eventId);
        }
        return jdbc.query(sql, params, (rs, i) -> new PaymentLedgerView(
                rs.getObject("id", UUID.class),
                rs.getObject("reservation_id", UUID.class),
                rs.getObject("event_id", UUID.class),
                rs.getString("seat_code"),
                rs.getString("user_id"),
                rs.getString("provider_payment_id"),
                rs.getInt("amount_cents"),
                rs.getString("status"),
                rs.getString("failure_reason"),
                toInstant(rs.getTimestamp("created_at"))
        ));
    }

    public List<IdempotencyLedgerView> listIdempotencyKeys(int limit) {
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        return jdbc.query("""
                SELECT scope, idempotency_key, left(request_hash, 16) AS hash_prefix,
                       status, response_status, created_at
                FROM idempotency_keys
                ORDER BY created_at DESC
                LIMIT :limit
                """, new MapSqlParameterSource("limit", safeLimit), (rs, i) -> new IdempotencyLedgerView(
                rs.getString("scope"),
                rs.getString("idempotency_key"),
                rs.getString("hash_prefix"),
                rs.getString("status"),
                rs.getObject("response_status", Integer.class),
                toInstant(rs.getTimestamp("created_at"))
        ));
    }

    public List<ReservationLedgerView> listReservations(String statusFilter, int limit) {
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        boolean hasFilter = statusFilter != null && !statusFilter.isBlank() && !"ALL".equalsIgnoreCase(statusFilter);
        String sql = hasFilter ? """
                SELECT r.id, r.event_id, s.seat_code, r.user_id, r.status, r.price_cents, r.strategy,
                       r.expires_at, r.confirmed_at, r.released_at, r.created_at
                FROM reservations r
                JOIN seats s ON s.id = r.seat_id
                WHERE r.status = :status
                ORDER BY r.created_at DESC
                LIMIT :limit
                """ : """
                SELECT r.id, r.event_id, s.seat_code, r.user_id, r.status, r.price_cents, r.strategy,
                       r.expires_at, r.confirmed_at, r.released_at, r.created_at
                FROM reservations r
                JOIN seats s ON s.id = r.seat_id
                ORDER BY r.created_at DESC
                LIMIT :limit
                """;
        MapSqlParameterSource params = new MapSqlParameterSource("limit", safeLimit);
        if (hasFilter) {
            params.addValue("status", statusFilter.toUpperCase());
        }
        return jdbc.query(sql, params, (rs, i) -> new ReservationLedgerView(
                rs.getObject("id", UUID.class),
                rs.getObject("event_id", UUID.class),
                rs.getString("seat_code"),
                rs.getString("user_id"),
                rs.getString("status"),
                rs.getInt("price_cents"),
                rs.getString("strategy"),
                toInstant(rs.getTimestamp("expires_at")),
                toInstant(rs.getTimestamp("confirmed_at")),
                toInstant(rs.getTimestamp("released_at")),
                toInstant(rs.getTimestamp("created_at"))
        ));
    }

    public SystemHealthSnapshot systemHealth() {
        String pgVersion = jdbc.queryForObject("SHOW server_version", new MapSqlParameterSource(), String.class);

        boolean redisUp = false;
        double redisPingMs = -1;
        try {
            long t0 = System.nanoTime();
            // Always use redis.execute(...) so pooled connections are safely released back to Lettuce/Jedis.
            String pong = redis.execute((RedisCallback<String>) RedisConnectionCommands::ping);
            redisPingMs = Math.round(((System.nanoTime() - t0) / 1_000_000.0) * 100.0) / 100.0;
            redisUp = "PONG".equalsIgnoreCase(pong);
        } catch (Exception ignored) {
            redisUp = false;
        }

        int active = 0, idle = 0, pending = 0, max = 0;
        if (dataSource instanceof HikariDataSource hikari) {
            HikariPoolMXBean bean = hikari.getHikariPoolMXBean();
            if (bean != null) {
                active = bean.getActiveConnections();
                idle = bean.getIdleConnections();
                pending = bean.getThreadsAwaitingConnection();
            }
            max = hikari.getMaximumPoolSize();
        }

        MemoryMXBean mem = ManagementFactory.getMemoryMXBean();
        long heapUsedMb = mem.getHeapMemoryUsage().getUsed() / (1024 * 1024);
        long heapMaxMb = mem.getHeapMemoryUsage().getMax() / (1024 * 1024);

        return new SystemHealthSnapshot(
                pgVersion == null ? "unknown" : pgVersion,
                redisUp,
                redisPingMs,
                active,
                idle,
                pending,
                max,
                heapUsedMb,
                heapMaxMb,
                count("SELECT COUNT(*) FROM reservations"),
                count("SELECT COUNT(*) FROM payments"),
                count("SELECT COUNT(*) FROM tickets"),
                count("SELECT COUNT(*) FROM outbox_events WHERE status = 'PENDING'"),
                count("SELECT COUNT(*) FROM outbox_events WHERE status = 'FAILED'"),
                count("SELECT COUNT(*) FROM idempotency_keys"),
                System.getProperty("java.version"),
                virtualThreadsEnabled,
                Instant.now()
        );
    }

    private int count(String sql) {
        Integer n = jdbc.queryForObject(sql, new MapSqlParameterSource(), Integer.class);
        return n == null ? 0 : n;
    }

    private Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
