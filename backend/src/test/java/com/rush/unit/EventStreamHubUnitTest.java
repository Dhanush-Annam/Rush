package com.rush.unit;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.stream.EventStreamHub;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.ObjectMapper;

import java.lang.reflect.Constructor;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class EventStreamHubUnitTest {

    private final ObjectMapper objectMapper = new ObjectMapper();

    private EventStreamHub newHub(RushProperties.Sse sseProps,
                                  StringRedisTemplate redis,
                                  Object sender) throws Exception {
        Class<?> senderType = Class.forName("com.rush.stream.EventStreamHub$EmitterSender");
        Constructor<EventStreamHub> ctor = EventStreamHub.class.getDeclaredConstructor(
                StringRedisTemplate.class,
                ObjectMapper.class,
                RushProperties.Sse.class,
                io.micrometer.core.instrument.MeterRegistry.class,
                senderType
        );
        ctor.setAccessible(true);
        return ctor.newInstance(redis, objectMapper, sseProps, new SimpleMeterRegistry(), sender);
    }

    private Object noOpSender() throws Exception {
        Class<?> senderType = Class.forName("com.rush.stream.EventStreamHub$EmitterSender");
        return java.lang.reflect.Proxy.newProxyInstance(
                senderType.getClassLoader(),
                new Class<?>[]{senderType},
                (proxy, method, args) -> null
        );
    }

    private Object blockingOrCountingSender(CountDownLatch blockGate, AtomicInteger sentCount) throws Exception {
        Class<?> senderType = Class.forName("com.rush.stream.EventStreamHub$EmitterSender");
        return java.lang.reflect.Proxy.newProxyInstance(
                senderType.getClassLoader(),
                new Class<?>[]{senderType},
                (proxy, method, args) -> {
                    sentCount.incrementAndGet();
                    if (blockGate != null) {
                        blockGate.await(5, TimeUnit.SECONDS);
                    }
                    return null;
                }
        );
    }

    @Test
    void enforcesFiniteTimeoutAndGlobalPerIpPerEventAndTrackedEventLimits() throws Exception {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        RushProperties.Sse props = new RushProperties.Sse(
                true,
                3,      // global max
                2,      // per-IP max
                2,      // per-event max
                2,      // max tracked events
                120_000L,
                15_000L,
                30,
                10,
                8,
                2,
                32
        );
        EventStreamHub hub = newHub(props, redis, noOpSender());
        UUID event1 = UUID.randomUUID();
        UUID event2 = UUID.randomUUID();
        UUID event3 = UUID.randomUUID();

        SseEmitter e1 = hub.subscribe(event1, "203.0.113.1");
        assertThat(e1.getTimeout()).isEqualTo(120_000L);
        hub.subscribe(event1, "203.0.113.2");

        // Per-event cap (2) hit
        assertThatThrownBy(() -> hub.subscribe(event1, "203.0.113.3"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("SSE_EVENT_LIMIT_REACHED");

        // Subscribe on event2 from same IP as first client -> ok (per-IP=2, global=3)
        hub.subscribe(event2, "203.0.113.1");

        // Global cap (3) hit
        assertThatThrownBy(() -> hub.subscribe(event2, "203.0.113.4"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("SSE_LIMIT_REACHED");

        // Shutdown cleans everything cleanly
        hub.shutdown();
        assertThat(hub.totalSubscriberCount()).isZero();
        assertThat(hub.trackedEventCount()).isZero();
        assertThat(hub.ipSubscriberCount("203.0.113.1")).isZero();

        // After shutdown, new subscriptions fail fast with 503
        assertThatThrownBy(() -> hub.subscribe(event3, "203.0.113.9"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("SSE_UNAVAILABLE");
    }

    @Test
    void enforcesPerIpAndTrackedEventCapsIndependently() throws Exception {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        RushProperties.Sse props = new RushProperties.Sse(
                true, 20, 1, 10, 2, 60_000L, 15_000L, 30, 10, 8, 2, 32
        );
        EventStreamHub hub = newHub(props, redis, noOpSender());
        UUID ev1 = UUID.randomUUID();
        UUID ev2 = UUID.randomUUID();
        UUID ev3 = UUID.randomUUID();

        hub.subscribe(ev1, "198.51.100.1");
        assertThatThrownBy(() -> hub.subscribe(ev2, "198.51.100.1"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("SSE_IP_LIMIT_REACHED");

        hub.subscribe(ev2, "198.51.100.2");
        assertThatThrownBy(() -> hub.subscribe(ev3, "198.51.100.3"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("SSE_EVENT_LIMIT_REACHED");

        // Malformed or unknown event messages from Redis must never allocate event buckets
        hub.onRedisMessage("{\"not\":\"envelope\"}");
        hub.onRedisMessage(objectMapper.writeValueAsString(
                new EventStreamHub.StreamEnvelope(UUID.randomUUID().toString(), "seat-update", "{}")
        ));
        assertThat(hub.trackedEventCount()).isEqualTo(2);

        hub.shutdown();
    }

    @Test
    void stalledClientNeverBlocksPublisherAndBufferOverflowEvictsSlowClient() throws Exception {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        when(redis.convertAndSend(anyString(), anyString())).thenThrow(new RuntimeException("Redis down"));

        CountDownLatch gate = new CountDownLatch(1);
        AtomicInteger sends = new AtomicInteger(0);
        RushProperties.Sse props = new RushProperties.Sse(
                true, 10, 10, 10, 10, 60_000L, 15_000L, 30, 10, 2, 1, 16
        );
        EventStreamHub hub = newHub(props, redis, blockingOrCountingSender(gate, sends));
        UUID eventId = UUID.randomUUID();
        hub.subscribe(eventId, "192.0.2.10");

        // Wait briefly until the single dispatch thread is blocked inside send("connected")
        long deadline = System.currentTimeMillis() + 2000;
        while (sends.get() == 0 && System.currentTimeMillis() < deadline) {
            Thread.sleep(10);
        }

        // Publisher + heartbeat calls must return immediately even while the dispatch thread is stalled,
        // and exceeding maxPendingEventsPerClient (2) must evict the slow client cleanly.
        long start = System.nanoTime();
        for (int i = 0; i < 6; i++) {
            hub.publishSeatUpdate(eventId, UUID.randomUUID(), "HELD", Instant.now().plusSeconds(60));
        }
        hub.sendHeartbeats();
        long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);

        assertThat(elapsedMs).isLessThan(1000L);
        assertThat(hub.totalSubscriberCount()).isZero();
        assertThat(hub.subscriberCount(eventId)).isZero();
        assertThat(hub.trackedEventCount()).isZero();

        gate.countDown();
        hub.shutdown();
    }

    @Test
    void concurrentSubscribeAndCloseLeavesZeroLeakedCountersOrOrphanedBuckets() throws Exception {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        RushProperties.Sse props = new RushProperties.Sse(
                true, 500, 500, 500, 10, 60_000L, 15_000L, 1000, 10, 16, 4, 256
        );
        EventStreamHub hub = newHub(props, redis, noOpSender());
        UUID eventId = UUID.randomUUID();

        int tasks = 120;
        ExecutorService pool = Executors.newFixedThreadPool(16);
        List<Future<?>> futures = new ArrayList<>();
        for (int i = 0; i < tasks; i++) {
            final int idx = i;
            futures.add(pool.submit(() -> {
                SseEmitter emitter = hub.subscribe(eventId, "198.51.100." + (idx % 10));
                hub.publishSeatUpdate(eventId, UUID.randomUUID(), "HELD", null);
                emitter.complete();
            }));
        }
        for (Future<?> f : futures) {
            f.get(10, TimeUnit.SECONDS);
        }
        pool.shutdownNow();

        // Trigger double-close / shutdown idempotency
        hub.shutdown();
        hub.shutdown();

        assertThat(hub.totalSubscriberCount()).isZero();
        assertThat(hub.subscriberCount(eventId)).isZero();
        assertThat(hub.trackedEventCount()).isZero();
    }
}
