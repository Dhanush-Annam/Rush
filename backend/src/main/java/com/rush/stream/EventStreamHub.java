package com.rush.stream;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Bounded, multi-replica Server-Sent Events (SSE) hub backed by Redis Pub/Sub.
 *
 * <p>Safety invariants:
 * <ul>
 *   <li>Finite emitter lifetime ({@code rush.sse.emitter-timeout-ms}).</li>
 *   <li>Enforced global, per-IP, per-event, and distinct-event-key limits.</li>
 *   <li>Atomic add/remove under {@code ConcurrentHashMap.compute} (no orphaned buckets).</li>
 *   <li>Exactly-once cleanup across completion, timeout, error, overflow, and shutdown.</li>
 *   <li>Non-blocking bounded async dispatch with per-client queues so stalled clients
 *       never block publisher, Redis Pub/Sub listener, or scheduler threads.</li>
 *   <li>SSE is best-effort notification only — never durable delivery.</li>
 * </ul>
 */
@Component
public class EventStreamHub {

    public static final String REDIS_CHANNEL = "rush:sse:events";
    private static final int MAX_FRAMES_PER_TURN = 8;
    private static final Logger log = LoggerFactory.getLogger(EventStreamHub.class);

    private final StringRedisTemplate redis;
    private final ObjectMapper objectMapper;
    private final RushProperties.Sse sseProps;
    private final EmitterSender sender;
    private final ExecutorService dispatchExecutor;

    private final ConcurrentHashMap<UUID, Set<ClientSubscription>> emittersByEvent = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<String, AtomicInteger> connectionsByIp = new ConcurrentHashMap<>();
    private final AtomicInteger totalConnections = new AtomicInteger(0);
    private final AtomicBoolean shuttingDown = new AtomicBoolean(false);

    private final Counter rejectedLimitCounter;
    private final Counter droppedSlowClientCounter;
    private final Counter dispatchRejectedCounter;

    @Autowired
    public EventStreamHub(StringRedisTemplate redis,
                          ObjectMapper objectMapper,
                          RushProperties properties,
                          MeterRegistry meterRegistry) {
        this(redis, objectMapper, properties.sse(), meterRegistry, EventStreamHub::defaultSend);
    }

    /**
     * Package-private constructor for deterministic unit testing with a custom emitter sender.
     */
    EventStreamHub(StringRedisTemplate redis,
                   ObjectMapper objectMapper,
                   RushProperties.Sse sseProps,
                   MeterRegistry meterRegistry,
                   EmitterSender sender) {
        this.redis = redis;
        this.objectMapper = objectMapper;
        this.sseProps = sseProps == null ? RushProperties.Sse.defaults() : sseProps;
        this.sender = sender == null ? EventStreamHub::defaultSend : sender;

        MeterRegistry registry = meterRegistry == null ? new SimpleMeterRegistry() : meterRegistry;
        Gauge.builder("rush.sse.active", totalConnections, AtomicInteger::get)
                .description("Currently open local SSE subscriptions")
                .register(registry);
        Gauge.builder("rush.sse.events_tracked", emittersByEvent, ConcurrentHashMap::size)
                .description("Distinct event IDs with active local SSE subscribers")
                .register(registry);
        this.rejectedLimitCounter = Counter.builder("rush.sse.rejected")
                .description("SSE connection attempts rejected due to configured limits")
                .register(registry);
        this.droppedSlowClientCounter = Counter.builder("rush.sse.dropped_slow")
                .description("SSE clients evicted because their outbound buffer overflowed")
                .register(registry);
        this.dispatchRejectedCounter = Counter.builder("rush.sse.dispatch_rejected")
                .description("SSE frames dropped because the bounded dispatch executor was saturated")
                .register(registry);

        AtomicInteger threadSeq = new AtomicInteger(1);
        ThreadFactory threadFactory = runnable -> {
            Thread t = new Thread(runnable, "rush-sse-dispatch-" + threadSeq.getAndIncrement());
            t.setDaemon(true);
            return t;
        };
        int threads = Math.max(1, this.sseProps.dispatchThreads());
        int queueCapacity = Math.max(1, this.sseProps.dispatchQueueCapacity());
        this.dispatchExecutor = new ThreadPoolExecutor(
                threads,
                threads,
                0L,
                TimeUnit.MILLISECONDS,
                new ArrayBlockingQueue<>(queueCapacity),
                threadFactory,
                new ThreadPoolExecutor.AbortPolicy()
        );
    }

    public record StreamEnvelope(String eventId, String eventName, String payloadJson) {}

    record OutboundFrame(String eventName, Object data) {}

    @FunctionalInterface
    interface EmitterSender {
        void send(SseEmitter emitter, OutboundFrame frame) throws IOException;
    }

    public SseEmitter subscribe(UUID eventId) {
        return subscribe(eventId, "unknown");
    }

    public SseEmitter subscribe(UUID eventId, String clientIp) {
        if (!sseProps.enabled() || shuttingDown.get()) {
            throw ApiException.serviceUnavailable("SSE_UNAVAILABLE", "Real-time stream is currently unavailable");
        }
        String normalizedIp = (clientIp == null || clientIp.isBlank()) ? "unknown" : clientIp.trim();

        // 1. Reserve global slot atomically.
        if (!tryIncrementBounded(totalConnections, sseProps.maxConnections())) {
            rejectedLimitCounter.increment();
            throw ApiException.tooManyRequests("SSE_LIMIT_REACHED", "Stream capacity reached; please retry shortly");
        }

        // 2. Reserve per-IP slot atomically.
        if (!tryReserveIpSlot(normalizedIp)) {
            totalConnections.decrementAndGet();
            rejectedLimitCounter.increment();
            throw ApiException.tooManyRequests("SSE_IP_LIMIT_REACHED", "Too many concurrent streams from your IP");
        }

        // 3. Create finite-lifetime emitter & subscription.
        SseEmitter emitter = new SseEmitter(sseProps.emitterTimeoutMs());
        ClientSubscription sub = new ClientSubscription(eventId, normalizedIp, emitter, sseProps.maxPendingEventsPerClient());

        // 4. Register atomically under compute() so empty-bucket deletion can never orphan a subscriber.
        AtomicBoolean registered = new AtomicBoolean(false);
        AtomicBoolean eventCapHit = new AtomicBoolean(false);
        AtomicBoolean trackedCapHit = new AtomicBoolean(false);
        emittersByEvent.compute(eventId, (id, existing) -> {
            if (existing == null) {
                if (emittersByEvent.size() >= sseProps.maxTrackedEvents()) {
                    trackedCapHit.set(true);
                    return null;
                }
                Set<ClientSubscription> fresh = ConcurrentHashMap.newKeySet();
                fresh.add(sub);
                registered.set(true);
                return fresh;
            }
            if (existing.size() >= sseProps.maxConnectionsPerEvent()) {
                eventCapHit.set(true);
                return existing;
            }
            existing.add(sub);
            registered.set(true);
            return existing;
        });

        if (!registered.get()) {
            releaseIpSlot(normalizedIp);
            totalConnections.decrementAndGet();
            rejectedLimitCounter.increment();
            if (trackedCapHit.get()) {
                throw ApiException.tooManyRequests("SSE_EVENT_LIMIT_REACHED", "Too many active event streams");
            }
            throw ApiException.tooManyRequests("SSE_EVENT_LIMIT_REACHED", "Too many concurrent viewers on this event stream");
        }

        // 5. Wire exactly-once cleanup for every terminal lifecycle signal.
        Runnable cleanup = () -> closeSubscription(sub, false);
        emitter.onCompletion(cleanup);
        emitter.onTimeout(cleanup);
        emitter.onError(ex -> closeSubscription(sub, false));

        // 6. Enqueue initial connected frame through the same non-blocking path.
        //    Wait if shutdown raced right after registration.
        if (shuttingDown.get()) {
            closeSubscription(sub, true);
            throw ApiException.serviceUnavailable("SSE_UNAVAILABLE", "Real-time stream is shutting down");
        }
        enqueueFrame(sub, new OutboundFrame("connected", Map.of(
                "eventId", eventId.toString(),
                "timestamp", Instant.now().toString()
        )));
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
     * Never performs blocking socket writes on the Redis listener thread.
     */
    public void onRedisMessage(String rawJson) {
        if (shuttingDown.get()) {
            return;
        }
        try {
            StreamEnvelope envelope = objectMapper.readValue(rawJson, StreamEnvelope.class);
            UUID eventId = UUID.fromString(envelope.eventId());
            if (!emittersByEvent.containsKey(eventId)) {
                return;
            }
            Object payload = objectMapper.readValue(envelope.payloadJson(), Object.class);
            broadcastLocal(eventId, envelope.eventName(), payload);
        } catch (Exception ex) {
            log.warn("Ignoring malformed Redis SSE message: {}", ex.getMessage());
        }
    }

    public int subscriberCount(UUID eventId) {
        Set<ClientSubscription> set = emittersByEvent.get(eventId);
        return set == null ? 0 : set.size();
    }

    public int totalSubscriberCount() {
        return totalConnections.get();
    }

    public int trackedEventCount() {
        return emittersByEvent.size();
    }

    public int ipSubscriberCount(String clientIp) {
        AtomicInteger count = connectionsByIp.get(clientIp);
        return count == null ? 0 : count.get();
    }

    @Scheduled(fixedRateString = "${rush.sse.heartbeat-interval-ms:15000}")
    public void sendHeartbeats() {
        if (shuttingDown.get() || emittersByEvent.isEmpty()) {
            return;
        }
        long ts = Instant.now().toEpochMilli();
        OutboundFrame ping = new OutboundFrame("ping", Map.of("ts", ts));
        for (Set<ClientSubscription> set : emittersByEvent.values()) {
            for (ClientSubscription sub : set) {
                enqueueFrame(sub, ping);
            }
        }
    }

    @PreDestroy
    public void shutdown() {
        if (!shuttingDown.compareAndSet(false, true)) {
            return;
        }
        List<ClientSubscription> snapshot = new ArrayList<>();
        for (Set<ClientSubscription> set : emittersByEvent.values()) {
            snapshot.addAll(set);
        }
        for (ClientSubscription sub : snapshot) {
            closeSubscription(sub, true);
        }
        dispatchExecutor.shutdownNow();
        try {
            dispatchExecutor.awaitTermination(2, TimeUnit.SECONDS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
    }

    private void publishDistributed(UUID eventId, String eventName, Object data) {
        if (shuttingDown.get()) {
            return;
        }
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
        Set<ClientSubscription> set = emittersByEvent.get(eventId);
        if (set == null || set.isEmpty()) {
            return;
        }
        OutboundFrame frame = new OutboundFrame(eventName, data);
        for (ClientSubscription sub : set) {
            enqueueFrame(sub, frame);
        }
    }

    private void enqueueFrame(ClientSubscription sub, OutboundFrame frame) {
        if (sub.closed.get() || shuttingDown.get()) {
            return;
        }
        if (!sub.queue.offer(frame)) {
            // Slow/stalled client exceeded its bounded buffer — evict cleanly without stalling publishers.
            droppedSlowClientCounter.increment();
            log.debug("Evicting slow SSE subscriber for event={} (buffer full)", sub.eventId);
            closeSubscription(sub, true);
            return;
        }
        scheduleDrain(sub);
    }

    private void scheduleDrain(ClientSubscription sub) {
        if (sub.closed.get() || sub.queue.isEmpty() || shuttingDown.get()) {
            return;
        }
        if (!sub.scheduled.compareAndSet(false, true)) {
            return;
        }
        try {
            dispatchExecutor.execute(() -> drain(sub));
        } catch (RejectedExecutionException ex) {
            sub.scheduled.set(false);
            dispatchRejectedCounter.increment();
            log.debug("SSE dispatch queue saturated; dropping non-durable frame for event={}", sub.eventId);
        }
    }

    private void drain(ClientSubscription sub) {
        try {
            int sent = 0;
            while (!sub.closed.get() && !shuttingDown.get() && sent < MAX_FRAMES_PER_TURN) {
                OutboundFrame frame = sub.queue.poll();
                if (frame == null) {
                    break;
                }
                sender.send(sub.emitter, frame);
                sent++;
            }
        } catch (Throwable ex) {
            closeSubscription(sub, true);
        } finally {
            sub.scheduled.set(false);
            if (!sub.closed.get() && !shuttingDown.get() && !sub.queue.isEmpty()) {
                scheduleDrain(sub);
            }
        }
    }

    private void closeSubscription(ClientSubscription sub, boolean completeEmitter) {
        if (!sub.closed.compareAndSet(false, true)) {
            return;
        }
        sub.queue.clear();
        emittersByEvent.computeIfPresent(sub.eventId, (id, set) -> {
            set.remove(sub);
            return set.isEmpty() ? null : set;
        });
        releaseIpSlot(sub.clientIp);
        totalConnections.decrementAndGet();
        if (completeEmitter) {
            try {
                sub.emitter.complete();
            } catch (Exception ignored) {
                // Servlet container may have already completed or aborted this async context.
            }
        }
    }

    private boolean tryReserveIpSlot(String clientIp) {
        AtomicBoolean acquired = new AtomicBoolean(false);
        connectionsByIp.compute(clientIp, (ip, counter) -> {
            if (counter == null) {
                acquired.set(true);
                return new AtomicInteger(1);
            }
            if (counter.get() >= sseProps.maxConnectionsPerIp()) {
                return counter;
            }
            counter.incrementAndGet();
            acquired.set(true);
            return counter;
        });
        return acquired.get();
    }

    private void releaseIpSlot(String clientIp) {
        connectionsByIp.computeIfPresent(clientIp, (ip, counter) ->
                counter.decrementAndGet() <= 0 ? null : counter);
    }

    private static boolean tryIncrementBounded(AtomicInteger counter, int limit) {
        while (true) {
            int current = counter.get();
            if (current >= limit) {
                return false;
            }
            if (counter.compareAndSet(current, current + 1)) {
                return true;
            }
        }
    }

    private static void defaultSend(SseEmitter emitter, OutboundFrame frame) throws IOException {
        emitter.send(SseEmitter.event().name(frame.eventName()).data(frame.data()));
    }

    private static final class ClientSubscription {
        final UUID eventId;
        final String clientIp;
        final SseEmitter emitter;
        final ArrayBlockingQueue<OutboundFrame> queue;
        final AtomicBoolean scheduled = new AtomicBoolean(false);
        final AtomicBoolean closed = new AtomicBoolean(false);

        ClientSubscription(UUID eventId, String clientIp, SseEmitter emitter, int queueCapacity) {
            this.eventId = eventId;
            this.clientIp = clientIp;
            this.emitter = emitter;
            this.queue = new ArrayBlockingQueue<>(Math.max(1, queueCapacity));
        }
    }
}
