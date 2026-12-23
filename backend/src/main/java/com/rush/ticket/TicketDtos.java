package com.rush.ticket;

import java.time.Instant;
import java.util.UUID;

public final class TicketDtos {

    private TicketDtos() {}

    public record TicketView(
            UUID id,
            String ticketCode,
            UUID reservationId,
            UUID eventId,
            String eventName,
            UUID seatId,
            String seatCode,
            String userId,
            Instant issuedAt
    ) {}
}
