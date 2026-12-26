package com.rush.event;

import com.rush.common.ApiException;
import com.rush.event.EventDtos.CreateEventRequest;
import com.rush.event.EventDtos.EventMetricsSnapshot;
import com.rush.event.EventDtos.EventSummary;
import com.rush.event.EventDtos.SeatView;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;
import org.springframework.transaction.annotation.Transactional;

import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

@Repository
public class EventRepository {

    private static final Set<String> ALLOWED_STATUSES = Set.of("DRAFT", "SCHEDULED", "LIVE", "SOLD_OUT", "ENDED");
    private static final Set<String> ALLOWED_CATEGORIES = Set.of("CONCERT", "FESTIVAL", "SPORTS", "WORKSHOP", "CONFERENCE", "THEATER");

    private final NamedParameterJdbcTemplate jdbc;

    public EventRepository(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public List<EventSummary> findAllSummaries() {
        return findAllSummaries(50, 0);
    }

    public List<EventSummary> findAllSummaries(int limit, int offset) {
        int safeLimit = Math.min(Math.max(limit, 1), 100);
        int safeOffset = Math.max(offset, 0);
        String sql = """
                SELECT e.id, e.slug, e.name, e.venue, e.category, e.description, e.organizer, e.status, e.currency,
                       e.starts_at, e.sale_starts_at, e.total_seats, e.max_seats_per_user,
                       COUNT(s.id) FILTER (WHERE s.status = 'AVAILABLE' OR (s.status = 'HELD' AND s.held_until < now())) AS available_seats,
                       COUNT(s.id) FILTER (WHERE s.status = 'HELD' AND s.held_until >= now()) AS held_seats,
                       COUNT(s.id) FILTER (WHERE s.status = 'BOOKED') AS booked_seats,
                       COALESCE(MIN(s.price_cents), 0) AS min_price_cents,
                       COALESCE(MAX(s.price_cents), 0) AS max_price_cents
                FROM events e
                LEFT JOIN seats s ON s.event_id = e.id
                GROUP BY e.id
                ORDER BY
                    CASE e.status WHEN 'LIVE' THEN 0 WHEN 'SCHEDULED' THEN 1 ELSE 2 END,
                    e.starts_at ASC
                LIMIT :limit OFFSET :offset
                """;
        return jdbc.query(sql, new MapSqlParameterSource()
                .addValue("limit", safeLimit)
                .addValue("offset", safeOffset), (rs, rowNum) -> mapSummary(rs));
    }

    public Optional<EventSummary> findSummaryById(UUID eventId) {
        String sql = """
                SELECT e.id, e.slug, e.name, e.venue, e.category, e.description, e.organizer, e.status, e.currency,
                       e.starts_at, e.sale_starts_at, e.total_seats, e.max_seats_per_user,
                       COUNT(s.id) FILTER (WHERE s.status = 'AVAILABLE' OR (s.status = 'HELD' AND s.held_until < now())) AS available_seats,
                       COUNT(s.id) FILTER (WHERE s.status = 'HELD' AND s.held_until >= now()) AS held_seats,
                       COUNT(s.id) FILTER (WHERE s.status = 'BOOKED') AS booked_seats,
                       COALESCE(MIN(s.price_cents), 0) AS min_price_cents,
                       COALESCE(MAX(s.price_cents), 0) AS max_price_cents
                FROM events e
                LEFT JOIN seats s ON s.event_id = e.id
                WHERE e.id = :eventId
                GROUP BY e.id
                """;
        return jdbc.query(sql, new MapSqlParameterSource("eventId", eventId), (rs, rowNum) -> mapSummary(rs))
                .stream().findFirst();
    }

    @Transactional
    public EventSummary createEvent(CreateEventRequest req, UUID createdByUserId) {
        UUID eventId = UUID.randomUUID();
        int totalSeats = req.rows() * req.cols();
        String slugBase = req.name().toLowerCase(Locale.ROOT)
                .replaceAll("[^a-z0-9]+", "-")
                .replaceAll("^-|-$", "");
        String slug = (slugBase.isBlank() ? "event" : slugBase.substring(0, Math.min(60, slugBase.length())))
                + "-" + eventId.toString().substring(0, 6);
        String status = normalizeStatus(req.status() == null ? "LIVE" : req.status());
        String category = req.category().trim().toUpperCase(Locale.ROOT);
        if (!ALLOWED_CATEGORIES.contains(category)) {
            throw ApiException.badRequest("INVALID_EVENT_CATEGORY", "Unsupported event category: " + req.category());
        }
        String organizer = (req.organizer() == null || req.organizer().isBlank()) ? "Rush Organizer" : req.organizer().trim();
        String description = req.description() == null ? "" : req.description().trim();

        jdbc.update("""
                INSERT INTO events (
                    id, slug, name, venue, category, description, organizer, status, currency,
                    starts_at, sale_starts_at, total_seats, max_seats_per_user, created_by
                ) VALUES (
                    :id, :slug, :name, :venue, :category, :description, :organizer, :status, 'INR',
                    now() + interval '21 days', now() - interval '5 minutes', :totalSeats, :maxPerUser, :createdBy
                )
                """, new MapSqlParameterSource()
                .addValue("id", eventId)
                .addValue("slug", slug)
                .addValue("name", req.name().trim())
                .addValue("venue", req.venue().trim())
                .addValue("category", category)
                .addValue("description", description)
                .addValue("organizer", organizer)
                .addValue("status", status)
                .addValue("totalSeats", totalSeats)
                .addValue("maxPerUser", req.maxSeatsPerUser())
                .addValue("createdBy", createdByUserId));

        int vipCutoff = Math.max(1, req.rows() / 4);
        int goldCutoff = Math.max(vipCutoff + 1, (req.rows() * 2) / 3);

        jdbc.update("""
                INSERT INTO seats (id, event_id, seat_code, section, row_label, seat_number, price_cents)
                SELECT
                    gen_random_uuid(),
                    :eventId,
                    chr(64 + r) || c,
                    CASE WHEN r <= :vipCutoff THEN 'VIP' WHEN r <= :goldCutoff THEN 'GOLD' ELSE 'SILVER' END,
                    chr(64 + r),
                    c,
                    CASE WHEN r <= :vipCutoff THEN :vipPrice WHEN r <= :goldCutoff THEN :goldPrice ELSE :silverPrice END
                FROM generate_series(1, :rows) AS r
                CROSS JOIN generate_series(1, :cols) AS c
                """, new MapSqlParameterSource()
                .addValue("eventId", eventId)
                .addValue("vipCutoff", vipCutoff)
                .addValue("goldCutoff", goldCutoff)
                .addValue("vipPrice", req.vipPriceCents())
                .addValue("goldPrice", req.goldPriceCents())
                .addValue("silverPrice", req.silverPriceCents())
                .addValue("rows", req.rows())
                .addValue("cols", req.cols()));

        return findSummaryById(eventId).orElseThrow();
    }

    public EventSummary updateStatus(UUID eventId, String rawStatus) {
        String status = normalizeStatus(rawStatus);
        int updated = jdbc.update(
                "UPDATE events SET status = :status WHERE id = :eventId",
                new MapSqlParameterSource().addValue("eventId", eventId).addValue("status", status)
        );
        if (updated == 0) {
            throw ApiException.notFound("EVENT_NOT_FOUND", "Event not found: " + eventId);
        }
        return findSummaryById(eventId).orElseThrow();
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
        return jdbc.query(sql, new MapSqlParameterSource("eventId", eventId), (rs, i) -> rs.getInt(1))
                .stream().findFirst();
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
        return jdbc.query(sql, new MapSqlParameterSource("eventId", eventId), (rs, i) ->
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
                )).stream().findFirst().orElse(null);
    }

    private String normalizeStatus(String raw) {
        String normalized = raw == null ? "LIVE" : raw.trim().toUpperCase(Locale.ROOT);
        if (!ALLOWED_STATUSES.contains(normalized)) {
            throw ApiException.badRequest("INVALID_EVENT_STATUS", "Unsupported event status: " + raw);
        }
        return normalized;
    }

    private EventSummary mapSummary(ResultSet rs) throws SQLException {
        int available = rs.getInt("available_seats");
        int held = rs.getInt("held_seats");
        String rawStatus = rs.getString("status");
        String effectiveStatus = ("LIVE".equals(rawStatus) && available == 0 && held == 0)
                ? "SOLD_OUT"
                : rawStatus;

        return new EventSummary(
                rs.getObject("id", UUID.class),
                rs.getString("slug"),
                rs.getString("name"),
                rs.getString("venue"),
                rs.getString("category"),
                rs.getString("description"),
                rs.getString("organizer"),
                effectiveStatus,
                rs.getString("currency"),
                toInstant(rs.getTimestamp("starts_at")),
                toInstant(rs.getTimestamp("sale_starts_at")),
                rs.getInt("total_seats"),
                available,
                held,
                rs.getInt("booked_seats"),
                rs.getInt("max_seats_per_user"),
                rs.getInt("min_price_cents"),
                rs.getInt("max_price_cents")
        );
    }

    private Instant toInstant(Timestamp ts) {
        return ts == null ? null : ts.toInstant();
    }
}
