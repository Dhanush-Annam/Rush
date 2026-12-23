package com.rush.stream;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

import java.io.IOException;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/**
 * In-memory Server-Sent Events (SSE) hub broadcasting real-time seat, metrics,
 * and waiting-room updates per event.
 */
@Component
public class EventStreamHub {

    private final ConcurrentHashMap<UUID, CopyOnWriteArrayList<SseEmitter>> emittersByEvent = new ConcurrentHashMap<>();

    public SseEmitter subscribe(UUID eventId) {
        SseEmitter emitter = new SseEmitter(0L); // No artificial timeout; heartbeat keeps proxies open.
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
        broadcast(eventId, "seat-update", payload);
    }

    public void publishQueueUpdate(UUID eventId, Object stats) {
        broadcast(eventId, "queue-update", stats);
    }

    public void publishEventRefresh(UUID eventId, String reason) {
        broadcast(eventId, "event-refresh", Map.of(
                "eventId", eventId.toString(),
                "reason", reason,
                "timestamp", Instant.now().toString()
        ));
    }

    public int subscriberCount(UUID eventId) {
        CopyOnWriteArrayList<SseEmitter> list = emittersByEvent.get(eventId);
        return list == null ? 0 : list.size();
    }

    @Scheduled(fixedRate = 15000)
    public void sendHeartbeats() {
        emittersByEvent.forEach((eventId, list) -> {
            if (!list.isEmpty()) {
                broadcast(eventId, "ping", Map.of("ts", Instant.now().toEpochMilli()));
            }
        });
    }

    private void broadcast(UUID eventId, String eventName, Object data) {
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
