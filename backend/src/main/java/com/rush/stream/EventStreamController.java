package com.rush.stream;

import org.springframework.http.MediaType;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.util.UUID;

@RestController
@RequestMapping("/api/events")
public class EventStreamController {

    private final EventStreamHub eventStreamHub;

    public EventStreamController(EventStreamHub eventStreamHub) {
        this.eventStreamHub = eventStreamHub;
    }

    @GetMapping(path = "/{eventId}/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream(@PathVariable UUID eventId) {
        return eventStreamHub.subscribe(eventId);
    }
}
