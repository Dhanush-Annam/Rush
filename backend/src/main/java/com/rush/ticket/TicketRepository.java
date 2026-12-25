package com.rush.ticket;

import com.rush.ticket.TicketDtos.TicketView;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

@Repository
public class TicketRepository {

    private final NamedParameterJdbcTemplate jdbc;

    public TicketRepository(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    /**
     * Idempotent ticket issuance: if the outbox event is replayed after a crash,
     * ON CONFLICT (reservation_id) DO NOTHING guarantees exact-once ticket creation.
     */
    public boolean issueTicketIdempotently(UUID reservationId, UUID eventId, UUID seatId, String userId, String seatCode) {
        String compactId = reservationId.toString().replace("-", "").substring(0, 12).toUpperCase();
        String ticketCode = "RUSH-" + seatCode + "-" + compactId;
        String sql = """
                INSERT INTO tickets (id, ticket_code, reservation_id, event_id, seat_id, user_id, seat_code)
                VALUES (:id, :ticketCode, :reservationId, :eventId, :seatId, :userId, :seatCode)
                ON CONFLICT (reservation_id) DO NOTHING
                """;
        int inserted = jdbc.update(sql, new MapSqlParameterSource()
                .addValue("id", UUID.randomUUID())
                .addValue("ticketCode", ticketCode)
                .addValue("reservationId", reservationId)
                .addValue("eventId", eventId)
                .addValue("seatId", seatId)
                .addValue("userId", userId)
                .addValue("seatCode", seatCode));
        return inserted > 0;
    }

    public List<TicketView> findByUserId(String userId) {
        String sql = """
                SELECT t.id, t.ticket_code, t.reservation_id, t.event_id, e.name AS event_name,
                       t.seat_id, t.seat_code, t.user_id, t.issued_at
                FROM tickets t
                JOIN events e ON e.id = t.event_id
                WHERE t.user_id = :userId
                ORDER BY t.issued_at DESC
                """;
        return jdbc.query(sql, new MapSqlParameterSource("userId", userId), (rs, i) -> new TicketView(
                rs.getObject("id", UUID.class),
                rs.getString("ticket_code"),
                rs.getObject("reservation_id", UUID.class),
                rs.getObject("event_id", UUID.class),
                rs.getString("event_name"),
                rs.getObject("seat_id", UUID.class),
                rs.getString("seat_code"),
                rs.getString("user_id"),
                rs.getTimestamp("issued_at").toInstant()
        ));
    }

    public Optional<TicketView> findByReservationId(UUID reservationId) {
        String sql = """
                SELECT t.id, t.ticket_code, t.reservation_id, t.event_id, e.name AS event_name,
                       t.seat_id, t.seat_code, t.user_id, t.issued_at
                FROM tickets t
                JOIN events e ON e.id = t.event_id
                WHERE t.reservation_id = :reservationId
                """;
        return jdbc.query(sql, new MapSqlParameterSource("reservationId", reservationId), (rs, i) -> new TicketView(
                rs.getObject("id", UUID.class),
                rs.getString("ticket_code"),
                rs.getObject("reservation_id", UUID.class),
                rs.getObject("event_id", UUID.class),
                rs.getString("event_name"),
                rs.getObject("seat_id", UUID.class),
                rs.getString("seat_code"),
                rs.getString("user_id"),
                rs.getTimestamp("issued_at").toInstant()
        )).stream().findFirst();
    }
}
