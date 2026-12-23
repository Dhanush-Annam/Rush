package com.rush.reservation;

import com.rush.common.ApiException;
import com.rush.reservation.ReservationDtos.HoldSeatRequest;
import com.rush.reservation.ReservationDtos.HoldSeatResponse;
import com.rush.reservation.ReservationDtos.ReleaseSeatRequest;
import com.rush.reservation.ReservationDtos.ReservationView;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
@RequestMapping("/api/reservations")
public class ReservationController {

    private final ReservationService reservationService;

    public ReservationController(ReservationService reservationService) {
        this.reservationService = reservationService;
    }

    @PostMapping("/holds")
    @ResponseStatus(HttpStatus.CREATED)
    public HoldSeatResponse holdSeat(@Valid @RequestBody HoldSeatRequest request) {
        return reservationService.holdSeat(request);
    }

    @PostMapping("/{reservationId}/release")
    public ReservationView releaseHold(@PathVariable UUID reservationId,
                                       @Valid @RequestBody ReleaseSeatRequest request) {
        return reservationService.releaseHold(reservationId, request);
    }

    @GetMapping("/{reservationId}")
    public ReservationView getReservation(@PathVariable UUID reservationId) {
        return reservationService.findReservationById(reservationId)
                .orElseThrow(() -> ApiException.notFound("RESERVATION_NOT_FOUND", "Reservation not found: " + reservationId));
    }
}
