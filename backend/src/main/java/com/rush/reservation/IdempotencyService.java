package com.rush.reservation;

import com.rush.common.ApiException;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;
import tools.jackson.databind.ObjectMapper;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.List;
import java.util.Optional;

@Service
public class IdempotencyService {

    private final NamedParameterJdbcTemplate jdbc;
    private final ObjectMapper objectMapper;
    private final Counter replayedCounter;

    public IdempotencyService(NamedParameterJdbcTemplate jdbc,
                              ObjectMapper objectMapper,
                              MeterRegistry meterRegistry) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
        this.replayedCounter = Counter.builder("rush.idempotency.replayed")
                .description("Number of requests served from idempotency_keys replay ledger")
                .register(meterRegistry);
    }

    public record ClaimResult<T>(boolean owner, Optional<T> cachedResponse) {}

    /**
     * Must be called inside the caller's PostgreSQL transaction so claim + work + completion commit atomically.
     * On concurrent identical keys, PostgreSQL blocks the second INSERT until the first tx commits/rolls back,
     * allowing immediate linearizable replay without sleeps or polling.
     */
    public <T> ClaimResult<T> claim(String scope, String key, Object requestPayload, Class<T> responseType) {
        String requestHash = sha256(objectMapper.writeValueAsString(requestPayload));

        String insertSql = """
                INSERT INTO idempotency_keys (scope, idempotency_key, request_hash, status)
                VALUES (:scope, :key, :hash, 'IN_PROGRESS')
                ON CONFLICT (scope, idempotency_key) DO NOTHING
                """;
        int inserted = jdbc.update(insertSql, new MapSqlParameterSource()
                .addValue("scope", scope)
                .addValue("key", key)
                .addValue("hash", requestHash));

        if (inserted == 1) {
            return new ClaimResult<>(true, Optional.empty());
        }

        String selectSql = """
                SELECT request_hash, status, response_body::text AS response_body
                FROM idempotency_keys
                WHERE scope = :scope AND idempotency_key = :key
                """;
        List<StoredRecord> rows = jdbc.query(selectSql, new MapSqlParameterSource()
                .addValue("scope", scope)
                .addValue("key", key), (rs, i) -> new StoredRecord(
                rs.getString("request_hash"),
                rs.getString("status"),
                rs.getString("response_body")
        ));

        if (rows.isEmpty()) {
            throw ApiException.conflict("IDEMPOTENCY_CONFLICT", "Concurrent idempotency state changed; please retry");
        }

        StoredRecord stored = rows.getFirst();
        if (!stored.requestHash().equals(requestHash)) {
            throw ApiException.unprocessable(
                    "IDEMPOTENCY_KEY_REUSED",
                    "Idempotency key was already used with a different request payload"
            );
        }
        if (!"COMPLETED".equals(stored.status()) || stored.responseBody() == null) {
            throw ApiException.conflict("IDEMPOTENCY_IN_PROGRESS", "A request with this idempotency key is still executing");
        }

        replayedCounter.increment();
        T replay = objectMapper.readValue(stored.responseBody(), responseType);
        return new ClaimResult<>(false, Optional.of(replay));
    }

    public void complete(String scope, String key, int httpStatus, Object responsePayload) {
        String json = objectMapper.writeValueAsString(responsePayload);
        String sql = """
                UPDATE idempotency_keys
                SET status = 'COMPLETED',
                    response_status = :httpStatus,
                    response_body = CAST(:body AS jsonb)
                WHERE scope = :scope AND idempotency_key = :key
                """;
        jdbc.update(sql, new MapSqlParameterSource()
                .addValue("scope", scope)
                .addValue("key", key)
                .addValue("httpStatus", httpStatus)
                .addValue("body", json));
    }

    private String sha256(String input) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            return HexFormat.of().formatHex(md.digest(input.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 not available", e);
        }
    }

    private record StoredRecord(String requestHash, String status, String responseBody) {}
}
