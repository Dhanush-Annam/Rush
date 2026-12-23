package com.rush.event;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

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
            String description,
            String organizer,
            String status,
            String currency,
            Instant startsAt,
            Instant saleStartsAt,
            int totalSeats,
            int availableSeats,
            int heldSeats,
            int bookedSeats,
            int maxSeatsPerUser,
            int minPriceCents,
            int maxPriceCents
    ) {}

    public record CreateEventRequest(
            @NotBlank @Size(min = 3, max = 160) String name,
            @NotBlank @Size(min = 3, max = 160) String venue,
            @NotBlank String category,
            @Size(max = 600) String description,
            @Size(max = 120) String organizer,
            @Min(1) @Max(20) int rows,
            @Min(1) @Max(24) int cols,
            @Min(1) @Max(10) int maxSeatsPerUser,
            @Min(0) int vipPriceCents,
            @Min(0) int goldPriceCents,
            @Min(0) int silverPriceCents,
            String status
    ) {}

    public record UpdateEventStatusRequest(@NotBlank String status) {}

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
