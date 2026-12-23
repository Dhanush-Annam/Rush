package com.rush.event;

import com.rush.event.EventDtos.EventMetricsSnapshot;
import com.rush.event.EventDtos.EventSummary;
import com.rush.event.EventDtos.SeatView;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public class EventRepository {

    private final NamedParameterJdbcTemplate jdbc;

    public EventRepository(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<EventSummary> findAllSummaries() {
        String sql = """
                SELECT e.id, e.slug, e.name, e.venue, e.category,
                       e.starts_at, e.sale_starts_at, e.total_seats, e.max_seats_per_user,
                       COUNT(s.id) FILTER (WHERE s.status = 'AVAILABLE' OR (s.status = 'HELD' AND s.held_until < now())) AS available_seats,
                       COUNT(s.id) FILTER (WHERE s.status = 'HELD' AND s.held_until >= now()) AS held_seats,
                       COUNT(s.id) FILTER (WHERE s.status = 'BOOKED') AS booked_seats
                FROM events e
                LEFT JOIN seats s ON s.event_id = e.id
                GROUP BY e.id
                ORDER BY e.starts_at ASC
                """;
        return jdbc.query(sql, (rs, rowNum) -> mapSummary(rs));
    }

    public Optional<EventSummary> findSummaryById(UUID eventId) {
        String sql = """
                SELECT e.id, e.slug, e.name, e.venue, e.category,
                       e.starts_at, e.sale_starts_at, e.total_seats, e.max_seats_per_user,
                       COUNT(s.id) FILTER (WHERE s.status = 'AVAILABLE' OR (s.status = 'HELD' AND s.held_until < now())) AS available_seats,
                       COUNT(s.id) FILTER (WHERE s.status = 'HELD' AND s.held_until >= now()) AS held_seats,
                       COUNT(s.id) FILTER (WHERE s.status = 'BOOKED') AS booked_seats
                FROM events e
                LEFT JOIN seats s ON s.event_id = e.id
                WHERE e.id = :eventId
                GROUP BY e.id
                """;
        List<EventSummary> rows = jdbc.query(sql, new MapSqlParameterSource("eventId", eventId), (rs, rowNum) -> mapSummary(rs));
        return rows.stream().findFirst();
    }

    public List<SeatView> findSeatsByEventId(UUID eventId) {
        String sql = """
                SELECT id, seat_code, section, row_label, seat_number, price_cents,
                       CASE WHEN status = 'HELD' AND held_until < now() THEN 'AVAILABLE' ELSE status END AS effective_status,
                       CASE WHEN status = 'HELD' AND held_until >= now() THEN held_until ELSE NULL END AS effective_held_until,
                       version
                FROM seats
                WHERE event_id = :eventId
                ORDER BY row_label ASC, seat_number ASC
                """;
        return jdbc.query(sql, new MapSqlParameterSource("eventId", eventId), (rs, rowNum) -> new SeatView(
                rs.getObject("id", UUID.class),
                rs.getString("seat_code"),
                rs.getString("section"),
                rs.getString("row_label"),
                rs.getInt("seat_number"),
                rs.getInt("price_cents"),
                rs.getString("effective_status"),
                toInstant(rs.getTimestamp("effective_held_until")),
                rs.getLong("version")
        ));
    }

    public Optional<Integer> findMaxSeatsPerUser(UUID eventId) {
        String sql = "SELECT max_seats_per_user FROM events WHERE id = :eventId";
        List<Integer> rows = jdbc.query(sql, new MapSqlParameterSource("eventId", eventId), (rs, i) -> rs.getInt(1));
        return rows.stream().findFirst();
    }

    public EventMetricsSnapshot getMetricsSnapshot(UUID eventId) {
        String sql = """
                SELECT
                    e.total_seats,
                    (SELECT COUNT(*) FROM seats s WHERE s.event_id = e.id AND (s.status = 'AVAILABLE' OR (s.status = 'HELD' AND s.held_until < now()))) AS available_seats,
                    (SELECT COUNT(*) FROM seats s WHERE s.event_id = e.id AND s.status = 'HELD' AND s.held_until >= now()) AS held_seats,
                    (SELECT COUNT(*) FROM seats s WHERE s.event_id = e.id AND s.status = 'BOOKED') AS booked_seats,
                    (SELECT COUNT(*) FROM reservations r WHERE r.event_id = e.id AND r.status = 'CONFIRMED') AS confirmed_reservations,
                    (SELECT COUNT(*) FROM reservations r WHERE r.event_id = e.id AND r.status = 'EXPIRED') AS expired_reservations,
                    (SELECT COUNT(*) FROM reservations r WHERE r.event_id = e.id AND r.status = 'REFUND_REQUIRED') AS refund_required_reservations,
                    (SELECT COUNT(*) FROM tickets t WHERE t.event_id = e.id) AS tickets_issued,
                    (SELECT COUNT(*) FROM outbox_events o WHERE o.status = 'PENDING') AS pending_outbox,
                    (SELECT COUNT(*) FROM (
                        SELECT seat_id FROM reservations WHERE event_id = e.id AND status = 'CONFIRMED'
                        GROUP BY seat_id HAVING COUNT(*) > 1
                    ) dup) AS oversold_seats
                FROM events e
                WHERE e.id = :eventId
                """;
        List<EventMetricsSnapshot> rows = jdbc.query(sql, new MapSqlParameterSource("eventId", eventId), (rs, i) ->
                new EventMetricsSnapshot(
                        eventId,
                        rs.getInt("total_seats"),
                        rs.getInt("available_seats"),
                        rs.getInt("held_seats"),
                        rs.getInt("booked_seats"),
                        rs.getInt("confirmed_reservations"),
                        rs.getInt("expired_reservations"),
                        rs.getInt("refund_required_reservations"),
                        rs.getInt("tickets_issued"),
                        rs.getInt("pending_outbox"),
                        rs.getInt("oversold_seats")
                ));
        return rows.stream().findFirst().orElse(null);
    }

    private EventSummary mapSummary(ResultSet rs) throws SQLException {
        return new EventSummary(
                rs.getObject("id", UUID.class),
                rs.getString("slug"),
                rs.getString("name"),
                rs.getString("venue"),
                rs.getString("category"),
                toInstant(rs.getTimestamp("starts_at")),
                toInstant(rs.getTimestamp("sale_starts_at")),
                rs.getInt("total_seats"),
                rs.getInt("available_seats"),
                rs.getInt("held_seats"),
                rs.getInt("booked_seats"),
                rs.getInt("max_seats_per_user")
        );
    }

    private Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
