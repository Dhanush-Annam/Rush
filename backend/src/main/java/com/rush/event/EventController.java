package com.rush.event;

import com.rush.auth.AuthTokenService;
import com.rush.auth.AuthTokenService.Claims;
import com.rush.common.ApiException;
import com.rush.event.EventDtos.CreateEventRequest;
import com.rush.event.EventDtos.EventMetricsSnapshot;
import com.rush.event.EventDtos.EventSummary;
import com.rush.event.EventDtos.SeatView;
import com.rush.event.EventDtos.UpdateEventStatusRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/events")
public class EventController {

    private final EventRepository eventRepository;
    private final AuthTokenService authTokenService;

    public EventController(EventRepository eventRepository, AuthTokenService authTokenService) {
        this.eventRepository = eventRepository;
        this.authTokenService = authTokenService;
    }

    @GetMapping
    public List<EventSummary> listEvents() {
        return eventRepository.findAllSummaries();
    }

    @GetMapping("/{eventId}")
    public EventSummary getEvent(@PathVariable UUID eventId) {
        return eventRepository.findSummaryById(eventId)
                .orElseThrow(() -> ApiException.notFound("EVENT_NOT_FOUND", "Event not found: " + eventId));
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public EventSummary createEvent(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @Valid @RequestBody CreateEventRequest request
    ) {
        Claims claims = requireAdmin(authHeader);
        return eventRepository.createEvent(request, claims.sub());
    }

    @PatchMapping("/{eventId}/status")
    public EventSummary updateStatus(
            @PathVariable UUID eventId,
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @Valid @RequestBody UpdateEventStatusRequest request
    ) {
        requireAdmin(authHeader);
        return eventRepository.updateStatus(eventId, request.status());
    }

    @GetMapping("/{eventId}/seats")
    public List<SeatView> listSeats(@PathVariable UUID eventId) {
        eventRepository.findMaxSeatsPerUser(eventId)
                .orElseThrow(() -> ApiException.notFound("EVENT_NOT_FOUND", "Event not found: " + eventId));
        return eventRepository.findSeatsByEventId(eventId);
    }

    @GetMapping("/{eventId}/metrics")
    public EventMetricsSnapshot getMetrics(@PathVariable UUID eventId) {
        EventMetricsSnapshot snapshot = eventRepository.getMetricsSnapshot(eventId);
        if (snapshot == null) {
            throw ApiException.notFound("EVENT_NOT_FOUND", "Event not found: " + eventId);
        }
        return snapshot;
    }

    private Claims requireAdmin(String authHeader) {
        Claims claims = authTokenService.verify(authHeader);
        if (!"ADMIN".equals(claims.role())) {
            throw ApiException.forbidden("ADMIN_REQUIRED", "Organizer (ADMIN) role required for this action");
        }
        return claims;
    }
}
