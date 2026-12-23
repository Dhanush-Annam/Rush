package com.rush.event;

import java.time.Instant;
import java.util.UUID;

public final class EventDtos {

    private EventDtos() {}

    public record EventSummary(
            UUID id,
            String slug,
            String name,
            String venue,
            String category,
            Instant startsAt,
            Instant saleStartsAt,
            int totalSeats,
            int availableSeats,
            int heldSeats,
            int bookedSeats,
            int maxSeatsPerUser
    ) {}

    public record SeatView(
            UUID id,
            String seatCode,
            String section,
            String rowLabel,
            int seatNumber,
            int priceCents,
            String status,
            Instant heldUntil,
            long version
    ) {}

    public record EventMetricsSnapshot(
            UUID eventId,
            int totalSeats,
            int availableSeats,
            int heldSeats,
            int bookedSeats,
            int confirmedReservations,
            int expiredReservations,
            int refundRequiredReservations,
            int ticketsIssued,
            int pendingOutboxEvents,
            int oversoldSeats
    ) {}
}
