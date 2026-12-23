package com.rush.event;

import com.rush.common.ApiException;
import com.rush.event.EventDtos.EventMetricsSnapshot;
import com.rush.event.EventDtos.EventSummary;
import com.rush.event.EventDtos.SeatView;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/events")
public class EventController {

    private final EventRepository eventRepository;

    public EventController(EventRepository eventRepository) {
        this.eventRepository = eventRepository;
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
