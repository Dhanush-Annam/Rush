package com.rush.reservation;

import com.rush.config.RushProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Periodically purges expired idempotency ledger rows in bounded batches
 * so {@code idempotency_keys} cannot grow unbounded in long-running deployments.
 */
@Component
public class IdempotencyCleanupJob {

    private static final Logger log = LoggerFactory.getLogger(IdempotencyCleanupJob.class);
    private static final int BATCH_LIMIT = 1000;

    private final NamedParameterJdbcTemplate jdbc;
    private final RushProperties properties;

    public IdempotencyCleanupJob(NamedParameterJdbcTemplate jdbc, RushProperties properties) {
        this.jdbc = jdbc;
        this.properties = properties;
    }

    @Scheduled(fixedDelayString = "${rush.idempotency.cleanup-interval-ms:300000}")
    public void cleanupScheduled() {
        if (!properties.reaper().enabled()) {
            return;
        }
        int deleted = purgeExpired(BATCH_LIMIT);
        if (deleted > 0) {
            log.info("Purged {} expired idempotency keys", deleted);
        }
    }

    public int purgeExpired(int limit) {
        return jdbc.update("""
                DELETE FROM idempotency_keys
                WHERE (scope, idempotency_key) IN (
                    SELECT scope, idempotency_key
                    FROM idempotency_keys
                    WHERE expires_at < now()
                    ORDER BY expires_at ASC
                    LIMIT :limit
                )
                """, new MapSqlParameterSource("limit", limit));
    }
}
