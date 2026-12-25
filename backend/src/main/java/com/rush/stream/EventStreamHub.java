package com.rush.stream;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * Multi-replica Server-Sent Events (SSE) hub backed by Redis Pub/Sub.
 *
 * <p>Events published on any backend replica fan out via {@value #REDIS_CHANNEL}
 * so every replica broadcasts real-time updates to its own local SSE subscribers.
 * Falls back to local-only delivery if Redis Pub/Sub is temporarily unavailable.
 */
@Component
public class EventStreamHub {

    public static final String REDIS_CHANNEL = "rush:sse:events";
    private static final Logger log = LoggerFactory.getLogger(EventStreamHub.class);

    private final StringRedisTemplate redis;
    private final ObjectMapper objectMapper;
    private final ConcurrentHashMap<UUID, CopyOnWriteArrayList<SseEmitter>> emittersByEvent = new ConcurrentHashMap<>();

    public EventStreamHub(StringRedisTemplate redis, ObjectMapper objectMapper) {
        this.redis = redis;
        this.objectMapper = objectMapper;
    }

    public record StreamEnvelope(String eventId, String eventName, String payloadJson) {}

    public SseEmitter subscribe(UUID eventId) {
        SseEmitter emitter = new SseEmitter(0L);
        CopyOnWriteArrayList<SseEmitter> list = emittersByEvent.computeIfAbsent(eventId, k -> new CopyOnWriteArrayList<>());
        list.add(emitter);

        Runnable cleanup = () -> remove(eventId, emitter);
        emitter.onCompletion(cleanup);
        emitter.onTimeout(cleanup);
        emitter.onError(ex -> cleanup.run());

        try {
            emitter.send(SseEmitter.event().name("connected").data(Map.of(
                    "eventId", eventId.toString(),
                    "timestamp", Instant.now().toString()
            )));
        } catch (IOException ex) {
            remove(eventId, emitter);
        }
        return emitter;
    }

    public void publishSeatUpdate(UUID eventId, UUID seatId, String status, Instant heldUntil) {
        Map<String, Object> payload = heldUntil == null
                ? Map.of("eventId", eventId.toString(), "seatId", seatId.toString(), "status", status)
                : Map.of("eventId", eventId.toString(), "seatId", seatId.toString(), "status", status, "heldUntil", heldUntil.toString());
        publishDistributed(eventId, "seat-update", payload);
    }

    public void publishQueueUpdate(UUID eventId, Object stats) {
        publishDistributed(eventId, "queue-update", stats);
    }

    public void publishEventRefresh(UUID eventId, String reason) {
        publishDistributed(eventId, "event-refresh", Map.of(
                "eventId", eventId.toString(),
                "reason", reason,
                "timestamp", Instant.now().toString()
        ));
    }

    /**
     * Invoked by RedisMessageListenerContainer when any replica publishes to {@value #REDIS_CHANNEL}.
     */
    public void onRedisMessage(String rawJson) {
        try {
            StreamEnvelope envelope = objectMapper.readValue(rawJson, StreamEnvelope.class);
            UUID eventId = UUID.fromString(envelope.eventId());
            Object payload = objectMapper.readValue(envelope.payloadJson(), Object.class);
            broadcastLocal(eventId, envelope.eventName(), payload);
        } catch (Exception ex) {
            log.warn("Ignoring malformed Redis SSE message: {}", ex.getMessage());
        }
    }

    public int subscriberCount(UUID eventId) {
        CopyOnWriteArrayList<SseEmitter> list = emittersByEvent.get(eventId);
        return list == null ? 0 : list.size();
    }

    @Scheduled(fixedRate = 15000)
    public void sendHeartbeats() {
        emittersByEvent.forEach((eventId, list) -> {
            if (!list.isEmpty()) {
                broadcastLocal(eventId, "ping", Map.of("ts", Instant.now().toEpochMilli()));
            }
        });
    }

    private void publishDistributed(UUID eventId, String eventName, Object data) {
        try {
            String payloadJson = objectMapper.writeValueAsString(data);
            String envelopeJson = objectMapper.writeValueAsString(new StreamEnvelope(eventId.toString(), eventName, payloadJson));
            redis.convertAndSend(REDIS_CHANNEL, envelopeJson);
        } catch (Exception ex) {
            log.warn("Redis Pub/Sub unavailable, falling back to local SSE broadcast: {}", ex.getMessage());
            broadcastLocal(eventId, eventName, data);
        }
    }

    private void broadcastLocal(UUID eventId, String eventName, Object data) {
        CopyOnWriteArrayList<SseEmitter> list = emittersByEvent.get(eventId);
        if (list == null || list.isEmpty()) {
            return;
        }
        for (SseEmitter emitter : list) {
            try {
                emitter.send(SseEmitter.event().name(eventName).data(data));
            } catch (IOException | IllegalStateException ex) {
                remove(eventId, emitter);
            }
        }
    }

    private void remove(UUID eventId, SseEmitter emitter) {
        CopyOnWriteArrayList<SseEmitter> list = emittersByEvent.get(eventId);
        if (list != null) {
            list.remove(emitter);
            if (list.isEmpty()) {
                emittersByEvent.remove(eventId, list);
            }
        }
    }
}
