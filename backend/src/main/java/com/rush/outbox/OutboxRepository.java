package com.rush.outbox;

import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.UUID;

@Repository
public class OutboxRepository {

    private final NamedParameterJdbcTemplate jdbc;
    private final ObjectMapper objectMapper;

    public OutboxRepository(NamedParameterJdbcTemplate jdbc, ObjectMapper objectMapper) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
    }

    public record OutboxRecord(
            long id,
            String eventType,
            String aggregateType,
            UUID aggregateId,
            String payloadJson,
            int attempts,
            int maxAttempts
    ) {}

    public long enqueue(String eventType, String aggregateType, UUID aggregateId, Object payload, int maxAttempts) {
        String json = objectMapper.writeValueAsString(payload);
        String sql = """
                INSERT INTO outbox_events (event_type, aggregate_type, aggregate_id, payload, max_attempts)
                VALUES (:eventType, :aggregateType, :aggregateId, CAST(:payload AS jsonb), :maxAttempts)
                RETURNING id
                """;
        Long id = jdbc.queryForObject(sql, new MapSqlParameterSource()
                .addValue("eventType", eventType)
                .addValue("aggregateType", aggregateType)
                .addValue("aggregateId", aggregateId)
                .addValue("payload", json)
                .addValue("maxAttempts", maxAttempts), Long.class);
        return id == null ? -1L : id;
    }

    /**
     * Claims a batch of pending outbox events safely across concurrent worker instances
     * using PostgreSQL FOR UPDATE SKIP LOCKED.
     */
    public List<OutboxRecord> lockPendingBatch(int batchSize) {
        String sql = """
                SELECT id, event_type, aggregate_type, aggregate_id, payload::text AS payload, attempts, max_attempts
                FROM outbox_events
                WHERE status = 'PENDING'
                  AND next_attempt_at <= now()
                ORDER BY id ASC
                LIMIT :batchSize
                FOR UPDATE SKIP LOCKED
                """;
        return jdbc.query(sql, new MapSqlParameterSource("batchSize", batchSize), (rs, i) -> new OutboxRecord(
                rs.getLong("id"),
                rs.getString("event_type"),
                rs.getString("aggregate_type"),
                rs.getObject("aggregate_id", UUID.class),
                rs.getString("payload"),
                rs.getInt("attempts"),
                rs.getInt("max_attempts")
        ));
    }

    /**
     * Atomically claims the next due pending outbox event with a 30-second lease
     * ({@code next_attempt_at}) so dispatch runs outside row locks and poison-pill
     * failures never abort other records or require nested savepoints.
     */
    public java.util.Optional<OutboxRecord> claimNextWithLease(int leaseSeconds) {
        String sql = """
                WITH picked AS (
                    SELECT id
                    FROM outbox_events
                    WHERE status = 'PENDING'
                      AND next_attempt_at <= now()
                    ORDER BY id ASC
                    LIMIT 1
                    FOR UPDATE SKIP LOCKED
                )
                UPDATE outbox_events o
                SET next_attempt_at = now() + make_interval(secs => :leaseSeconds)
                FROM picked
                WHERE o.id = picked.id
                RETURNING o.id, o.event_type, o.aggregate_type, o.aggregate_id,
                          o.payload::text AS payload, o.attempts, o.max_attempts
                """;
        return jdbc.query(sql, new MapSqlParameterSource("leaseSeconds", leaseSeconds), (rs, i) -> new OutboxRecord(
                rs.getLong("id"),
                rs.getString("event_type"),
                rs.getString("aggregate_type"),
                rs.getObject("aggregate_id", UUID.class),
                rs.getString("payload"),
                rs.getInt("attempts"),
                rs.getInt("max_attempts")
        )).stream().findFirst();
    }

    public void markPublished(long id) {
        String sql = """
                UPDATE outbox_events
                SET status = 'PUBLISHED',
                    published_at = now(),
                    attempts = attempts + 1,
                    last_error = NULL
                WHERE id = :id
                """;
        jdbc.update(sql, new MapSqlParameterSource("id", id));
    }

    public void markRetryOrFailed(long id, int currentAttempts, int maxAttempts, String errorMessage) {
        int nextAttemptCount = currentAttempts + 1;
        boolean exhausted = nextAttemptCount >= maxAttempts;
        long backoffSeconds = Math.min(60L, 1L << Math.min(6, nextAttemptCount));
        String sql = exhausted ? """
                UPDATE outbox_events
                SET status = 'FAILED',
                    attempts = :attempts,
                    last_error = :error
                WHERE id = :id
                """ : """
                UPDATE outbox_events
                SET attempts = :attempts,
                    next_attempt_at = now() + make_interval(secs => :backoff),
                    last_error = :error
                WHERE id = :id
                """;
        jdbc.update(sql, new MapSqlParameterSource()
                .addValue("id", id)
                .addValue("attempts", nextAttemptCount)
                .addValue("backoff", backoffSeconds)
                .addValue("error", errorMessage == null ? "Unknown error" : errorMessage.substring(0, Math.min(500, errorMessage.length()))));
    }
}
