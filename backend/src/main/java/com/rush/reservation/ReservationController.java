package com.rush.reservation;

import com.rush.auth.AuthGuard;
import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.queue.AdmissionTokenService;
import com.rush.queue.RateLimiterService;
import com.rush.queue.RateLimiterService.RateLimitResult;
import com.rush.reservation.ReservationDtos.HoldSeatRequest;
import com.rush.reservation.ReservationDtos.HoldSeatResponse;
import com.rush.reservation.ReservationDtos.ReleaseSeatRequest;
import com.rush.reservation.ReservationDtos.ReservationView;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
@RequestMapping("/api/reservations")
public class ReservationController {

    private final ReservationService reservationService;
    private final AdmissionTokenService admissionTokenService;
    private final RateLimiterService rateLimiterService;
    private final AuthGuard authGuard;
    private final RushProperties properties;

    public ReservationController(ReservationService reservationService,
                                 AdmissionTokenService admissionTokenService,
                                 RateLimiterService rateLimiterService,
                                 AuthGuard authGuard,
                                 RushProperties properties) {
        this.reservationService = reservationService;
        this.admissionTokenService = admissionTokenService;
        this.rateLimiterService = rateLimiterService;
        this.authGuard = authGuard;
        this.properties = properties;
    }

    @PostMapping("/holds")
    public ResponseEntity<HoldSeatResponse> holdSeat(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestHeader(value = "X-Admission-Token", required = false) String admissionToken,
            @Valid @RequestBody HoldSeatRequest request
    ) {
        authGuard.verifyOwnershipIfRequired(authHeader, request.userId());

        RateLimitResult rl = rateLimiterService.check("hold:" + request.eventId() + ":" + request.userId());
        if (!rl.allowed()) {
            throw ApiException.tooManyRequests(
                    "RATE_LIMIT_EXCEEDED",
                    "Too many hold requests; retry after " + Math.max(1, rl.retryAfterMs() / 1000L) + "s"
            );
        }

        if (properties.admission().enforce()) {
            admissionTokenService.verify(admissionToken, request.eventId(), request.userId());
        }

        HoldSeatResponse response = reservationService.holdSeat(request);
        return ResponseEntity.status(HttpStatus.CREATED)
                .header("X-RateLimit-Remaining", String.valueOf(rl.remaining()))
                .body(response);
    }

    @PostMapping("/{reservationId}/release")
    public ReservationView releaseHold(
            @PathVariable UUID reservationId,
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @Valid @RequestBody ReleaseSeatRequest request
    ) {
        authGuard.verifyOwnershipIfRequired(authHeader, request.userId());
        return reservationService.releaseHold(reservationId, request);
    }

    @GetMapping("/{reservationId}")
    public ReservationView getReservation(
            @PathVariable UUID reservationId,
            @RequestHeader(value = "Authorization", required = false) String authHeader
    ) {
        ReservationView view = reservationService.findReservationById(reservationId)
                .orElseThrow(() -> ApiException.notFound("RESERVATION_NOT_FOUND", "Reservation not found: " + reservationId));
        authGuard.verifyOwnershipIfRequired(authHeader, view.userId());
        return view;
    }
}
