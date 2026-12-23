package com.rush.ticket;

import com.rush.common.ApiException;
import com.rush.ticket.TicketDtos.TicketView;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/tickets")
public class TicketController {

    private final TicketRepository ticketRepository;

    public TicketController(TicketRepository ticketRepository) {
        this.ticketRepository = ticketRepository;
    }

    @GetMapping
    public List<TicketView> listUserTickets(@RequestParam String userId) {
        return ticketRepository.findByUserId(userId);
    }

    @GetMapping("/reservation/{reservationId}")
    public TicketView getByReservation(@PathVariable UUID reservationId) {
        return ticketRepository.findByReservationId(reservationId)
                .orElseThrow(() -> ApiException.notFound("TICKET_NOT_FOUND", "Ticket not yet issued for reservation: " + reservationId));
    }
}
