package com.rush.stream;

import com.rush.common.ApiException;
import com.rush.common.ClientIpResolver;
import com.rush.config.RushProperties;
import com.rush.event.EventRepository;
import com.rush.queue.RateLimiterService;
import com.rush.queue.RateLimiterService.RateLimitResult;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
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
    private final EventRepository eventRepository;
    private final RateLimiterService rateLimiterService;
    private final ClientIpResolver clientIpResolver;
    private final RushProperties properties;

    public EventStreamController(EventStreamHub eventStreamHub,
                                 EventRepository eventRepository,
                                 RateLimiterService rateLimiterService,
                                 ClientIpResolver clientIpResolver,
                                 RushProperties properties) {
        this.eventStreamHub = eventStreamHub;
        this.eventRepository = eventRepository;
        this.rateLimiterService = rateLimiterService;
        this.clientIpResolver = clientIpResolver;
        this.properties = properties;
    }

    @GetMapping(path = "/{eventId}/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public SseEmitter stream(@PathVariable UUID eventId,
                             HttpServletRequest request,
                             HttpServletResponse response) {
        if (!properties.sse().enabled()) {
            throw ApiException.serviceUnavailable("SSE_UNAVAILABLE", "Real-time stream is disabled");
        }

        String clientIp = clientIpResolver.resolve(request);

        // Rate-limit connection attempts before hitting PostgreSQL or allocating an emitter.
        RateLimitResult rl = rateLimiterService.checkStrict(
                "sse:" + clientIp,
                properties.sse().connectRateLimitMax(),
                properties.sse().connectRateLimitWindowSeconds()
        );
        if (!rl.allowed()) {
            throw ApiException.tooManyRequests(
                    "RATE_LIMIT_EXCEEDED",
                    "Too many stream connection attempts; retry after " + Math.max(1, rl.retryAfterMs() / 1000L) + "s"
            );
        }

        // Reject unknown event IDs so random UUID probes cannot allocate emitters or event keys.
        if (eventRepository.findMaxSeatsPerUser(eventId).isEmpty()) {
            throw ApiException.notFound("EVENT_NOT_FOUND", "Event not found: " + eventId);
        }

        response.setHeader("Cache-Control", "no-cache, no-transform");
        response.setHeader("X-Accel-Buffering", "no");

        return eventStreamHub.subscribe(eventId, clientIp);
    }
}
