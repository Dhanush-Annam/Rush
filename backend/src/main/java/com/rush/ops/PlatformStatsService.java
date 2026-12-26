package com.rush.ops;

import com.rush.config.RushProperties;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;

import java.time.Instant;

/**
 * Computes real-time platform inventory, invariant, and benchmark aggregates directly
 * from PostgreSQL alongside truthful runtime configuration flags. Never returns fabricated defaults.
 */
@Service
public class PlatformStatsService {

    private final NamedParameterJdbcTemplate jdbc;
    private final RushProperties properties;
    private final boolean virtualThreadsEnabled;

    public PlatformStatsService(
            NamedParameterJdbcTemplate jdbc,
            RushProperties properties,
            @Value("${spring.threads.virtual.enabled:false}") boolean virtualThreadsEnabled
    ) {
        this.jdbc = jdbc;
        this.properties = properties;
        this.virtualThreadsEnabled = virtualThreadsEnabled;
    }

    public record PlatformOverview(
            int totalEvents,
            int liveEvents,
            int totalSeats,
            int availableSeats,
            int confirmedReservations,
            int ticketsIssued,
            int oversoldSeats,
            int idempotencyEntries,
            int simulationRuns,
            Double peakRps,
            Double bestHotSeatP95Ms,
            long totalDuplicateReplays,
            long totalCrashesRecovered,
            int holdTtlSeconds,
            boolean virtualThreadsEnabled,
            boolean chaosEnabled,
            boolean demoUsersSeeded,
            boolean enforceAuth,
            boolean admissionEnforced,
            boolean webhookSignatureEnforced,
            boolean demoCheckoutEnabled,
            Instant computedAt
    ) {}

    public PlatformOverview overview() {
        MapSqlParameterSource empty = new MapSqlParameterSource();
        return jdbc.queryForObject("""
                SELECT
                    (SELECT COUNT(*) FROM events) AS total_events,
                    (SELECT COUNT(*) FROM events WHERE status = 'LIVE') AS live_events,
                    (SELECT COUNT(*) FROM seats) AS total_seats,
                    (SELECT COUNT(*) FROM seats WHERE status = 'AVAILABLE' OR (status = 'HELD' AND held_until < now())) AS available_seats,
                    (SELECT COUNT(*) FROM reservations WHERE status = 'CONFIRMED') AS confirmed_reservations,
                    (SELECT COUNT(*) FROM tickets) AS tickets_issued,
                    (SELECT COUNT(*) FROM (
                        SELECT seat_id FROM reservations WHERE status = 'CONFIRMED'
                        GROUP BY seat_id HAVING COUNT(*) > 1
                    ) dup) AS oversold_seats,
                    (SELECT COUNT(*) FROM idempotency_keys) AS idempotency_entries,
                    (SELECT COUNT(*) FROM simulation_runs) AS simulation_runs,
                    (SELECT MAX(requests_per_second) FROM simulation_runs) AS peak_rps,
                    (SELECT MIN(p95_latency_ms) FROM simulation_runs WHERE scenario = 'HOT_SEAT_CONTENTION') AS best_hot_p95_ms,
                    (SELECT COALESCE(SUM(duplicate_replays), 0) FROM simulation_runs) AS total_dup_replays,
                    (SELECT COALESCE(SUM(simulated_crashes_recovered), 0) FROM simulation_runs) AS total_crashes_recovered
                """, empty, (rs, i) -> new PlatformOverview(
                rs.getInt("total_events"),
                rs.getInt("live_events"),
                rs.getInt("total_seats"),
                rs.getInt("available_seats"),
                rs.getInt("confirmed_reservations"),
                rs.getInt("tickets_issued"),
                rs.getInt("oversold_seats"),
                rs.getInt("idempotency_entries"),
                rs.getInt("simulation_runs"),
                rs.getObject("peak_rps", Double.class),
                rs.getObject("best_hot_p95_ms", Double.class),
                rs.getLong("total_dup_replays"),
                rs.getLong("total_crashes_recovered"),
                properties.hold().ttlSeconds(),
                virtualThreadsEnabled,
                properties.chaos().enabled(),
                Boolean.TRUE.equals(properties.seedDemoUsers()),
                properties.security().enforceAuth(),
                properties.admission().enforce(),
                properties.security().enforceWebhookSignature(),
                properties.demoCheckout().enabled(),
                Instant.now()
        ));
    }
}
