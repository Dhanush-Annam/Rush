package com.rush.reservation;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.time.Instant;
import java.util.UUID;

public final class ReservationDtos {

    private ReservationDtos() {}

    public record HoldSeatRequest(
            @NotNull UUID eventId,
            @NotNull UUID seatId,
            @NotBlank @Size(max = 100) String userId,
            HoldStrategy strategy
    ) {}

    public record HoldSeatResponse(
            UUID reservationId,
            UUID eventId,
            UUID seatId,
            String seatCode,
            String userId,
            UUID holdToken,
            String status,
            int priceCents,
            String strategy,
            Instant expiresAt
    ) {}

    public record ReleaseSeatRequest(
            @NotBlank @Size(max = 100) String userId,
            @NotNull UUID holdToken
    ) {}

    public record ReservationView(
            UUID reservationId,
            UUID eventId,
            UUID seatId,
            String seatCode,
            String userId,
            String status,
            int priceCents,
            String strategy,
            Instant expiresAt,
            Instant confirmedAt,
            Instant releasedAt,
            Instant createdAt
    ) {}
}
