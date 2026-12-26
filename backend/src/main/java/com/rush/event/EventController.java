package com.rush.event;

import com.rush.auth.AuthGuard;
import com.rush.auth.AuthTokenService.Claims;
import com.rush.common.ApiException;
import com.rush.event.EventDtos.CreateEventRequest;
import com.rush.event.EventDtos.EventMetricsSnapshot;
import com.rush.event.EventDtos.EventSummary;
import com.rush.event.EventDtos.SeatView;
import com.rush.event.EventDtos.UpdateEventStatusRequest;
import com.rush.ops.AuditLogRepository;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/events")
public class EventController {

    private final EventRepository eventRepository;
    private final AuthGuard authGuard;
    private final AuditLogRepository auditLogRepository;

    public EventController(EventRepository eventRepository,
                           AuthGuard authGuard,
                           AuditLogRepository auditLogRepository) {
        this.eventRepository = eventRepository;
        this.authGuard = authGuard;
        this.auditLogRepository = auditLogRepository;
    }

    @GetMapping
    public List<EventSummary> listEvents(
            @RequestParam(defaultValue = "50") int limit,
            @RequestParam(defaultValue = "0") int offset
    ) {
        return eventRepository.findAllSummaries(limit, offset);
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
        Claims claims = authGuard.requireAdmin(authHeader);
        EventSummary created = eventRepository.createEvent(request, claims.sub());
        auditLogRepository.record(
                claims.sub(),
                claims.email(),
                "EVENT_CREATED",
                "EVENT",
                created.id().toString(),
                Map.of("name", created.name(), "totalSeats", created.totalSeats(), "status", created.status())
        );
        return created;
    }

    @PatchMapping("/{eventId}/status")
    public EventSummary updateStatus(
            @PathVariable UUID eventId,
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @Valid @RequestBody UpdateEventStatusRequest request
    ) {
        Claims claims = authGuard.requireAdmin(authHeader);
        EventSummary updated = eventRepository.updateStatus(eventId, request.status());
        auditLogRepository.record(
                claims.sub(),
                claims.email(),
                "EVENT_STATUS_UPDATED",
                "EVENT",
                eventId.toString(),
                Map.of("status", updated.status())
        );
        return updated;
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
}
