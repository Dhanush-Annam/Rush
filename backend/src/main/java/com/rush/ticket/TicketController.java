package com.rush.ticket;

import com.rush.auth.AuthGuard;
import com.rush.common.ApiException;
import com.rush.ticket.TicketDtos.TicketView;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/tickets")
public class TicketController {

    private final TicketRepository ticketRepository;
    private final AuthGuard authGuard;

    public TicketController(TicketRepository ticketRepository, AuthGuard authGuard) {
        this.ticketRepository = ticketRepository;
        this.authGuard = authGuard;
    }

    @GetMapping
    public List<TicketView> listUserTickets(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam String userId
    ) {
        String normalizedUserId = userId == null ? "" : userId.trim();
        if (normalizedUserId.isEmpty() || normalizedUserId.length() > 100) {
            throw ApiException.badRequest("INVALID_PARAMETER", "userId must be between 1 and 100 characters");
        }
        authGuard.verifyOwnershipIfRequired(authHeader, normalizedUserId);
        return ticketRepository.findByUserId(normalizedUserId);
    }

    @GetMapping("/reservation/{reservationId}")
    public TicketView getByReservation(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @PathVariable UUID reservationId
    ) {
        TicketView view = ticketRepository.findByReservationId(reservationId)
                .orElseThrow(() -> ApiException.notFound("TICKET_NOT_FOUND", "Ticket not yet issued for reservation: " + reservationId));
        authGuard.verifyOwnershipIfRequired(authHeader, view.userId());
        return view;
    }
}
