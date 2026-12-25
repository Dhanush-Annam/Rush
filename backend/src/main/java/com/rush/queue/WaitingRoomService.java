package com.rush.queue;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.event.EventRepository;
import com.rush.queue.AdmissionTokenService.IssuedToken;
import com.rush.stream.EventStreamHub;
import org.springframework.data.redis.core.Cursor;
import org.springframework.data.redis.core.ScanOptions;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ZSetOperations.TypedTuple;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Redis-backed FIFO virtual waiting room using a monotonic sequence counter + ZSET.
 *
 * <p>Guarantees strict arrival ordering even when thousands of users join within the same millisecond.
 * Promoted users receive short-lived HMAC-SHA256 admission tokens bound to (eventId, userId).
 */
@Service
public class WaitingRoomService {

    private final StringRedisTemplate redis;
    private final AdmissionTokenService tokenService;
    private final EventStreamHub eventStreamHub;
    private final EventRepository eventRepository;
    private final RushProperties properties;
    private final Clock clock;

    public WaitingRoomService(StringRedisTemplate redis,
                              AdmissionTokenService tokenService,
                              EventStreamHub eventStreamHub,
                              EventRepository eventRepository,
                              RushProperties properties,
                              Clock clock) {
        this.redis = redis;
        this.tokenService = tokenService;
        this.eventStreamHub = eventStreamHub;
        this.eventRepository = eventRepository;
        this.properties = properties;
        this.clock = clock;
    }

    public record QueueStatusResponse(
            UUID eventId,
            String userId,
            String status, // WAITING | ADMITTED | NOT_JOINED
            Long position, // 1-based while WAITING
            long queueSize,
            long admittedCount,
            long estimatedWaitSeconds,
            String admissionToken,
            Instant tokenExpiresAt
    ) {}

    public record QueueStatsResponse(
            UUID eventId,
            long waitingCount,
            long admittedCount
    ) {}

    public record PromotionResult(
            UUID eventId,
            int promotedCount,
            List<String> promotedUserIds,
            long remainingWaiting
    ) {}

    public QueueStatusResponse join(UUID eventId, String userId) {
        ensureEventExists(eventId);
        String activeToken = getAdmittedToken(eventId, userId);
        if (activeToken != null) {
            return buildStatus(eventId, userId, "ADMITTED", null, activeToken);
        }

        String waitingKey = waitingKey(eventId);
        Long existingRank = redis.opsForZSet().rank(waitingKey, userId);
        if (existingRank == null) {
            Long seq = redis.opsForValue().increment(seqKey(eventId));
            redis.opsForZSet().addIfAbsent(waitingKey, userId, seq == null ? System.currentTimeMillis() : seq);
            redis.opsForSet().add(activeEventsKey(), eventId.toString());
            existingRank = redis.opsForZSet().rank(waitingKey, userId);
        }

        eventStreamHub.publishQueueUpdate(eventId, stats(eventId));
        return buildStatus(eventId, userId, "WAITING", existingRank == null ? null : existingRank + 1, null);
    }

    public QueueStatusResponse status(UUID eventId, String userId) {
        String activeToken = getAdmittedToken(eventId, userId);
        if (activeToken != null) {
            return buildStatus(eventId, userId, "ADMITTED", null, activeToken);
        }
        Long rank = redis.opsForZSet().rank(waitingKey(eventId), userId);
        if (rank != null) {
            return buildStatus(eventId, userId, "WAITING", rank + 1, null);
        }
        return buildStatus(eventId, userId, "NOT_JOINED", null, null);
    }

    public PromotionResult promoteBatch(UUID eventId, int count) {
        if (count <= 0) {
            return new PromotionResult(eventId, 0, List.of(), size(waitingKey(eventId)));
        }

        Set<TypedTuple<String>> popped = redis.opsForZSet().popMin(waitingKey(eventId), count);
        List<String> promoted = new ArrayList<>();
        if (popped != null) {
            Duration ttl = Duration.ofSeconds(properties.admission().tokenTtlSeconds());
            for (TypedTuple<String> entry : popped) {
                String userId = entry.getValue();
                if (userId == null) {
                    continue;
                }
                IssuedToken issued = tokenService.issue(eventId, userId);
                redis.opsForValue().set(admittedUserKey(eventId, userId), issued.token(), ttl);
                redis.opsForValue().increment(admittedCounterKey(eventId));
                promoted.add(userId);
            }
        }

        long remaining = size(waitingKey(eventId));
        if (remaining == 0) {
            redis.opsForSet().remove(activeEventsKey(), eventId.toString());
        }

        if (!promoted.isEmpty()) {
            eventStreamHub.publishQueueUpdate(eventId, stats(eventId));
        }

        return new PromotionResult(eventId, promoted.size(), promoted, remaining);
    }

    public QueueStatsResponse stats(UUID eventId) {
        long waiting = size(waitingKey(eventId));
        String admittedRaw = redis.opsForValue().get(admittedCounterKey(eventId));
        long admitted = 0L;
        if (admittedRaw != null) {
            try {
                admitted = Long.parseLong(admittedRaw);
            } catch (NumberFormatException ignored) {
                admitted = 0L;
            }
        }
        return new QueueStatsResponse(eventId, waiting, admitted);
    }

    private void ensureEventExists(UUID eventId) {
        if (eventRepository.findMaxSeatsPerUser(eventId).isEmpty()) {
            throw ApiException.notFound("EVENT_NOT_FOUND", "Event not found: " + eventId);
        }
    }

    public void reset(UUID eventId) {
        redis.delete(List.of(waitingKey(eventId), seqKey(eventId), admittedCounterKey(eventId)));
        // Use non-blocking SCAN instead of KEYS so resets never stall Redis.
        deleteByPattern("rush:queue:" + eventId + ":admitted:*");
        redis.opsForSet().remove(activeEventsKey(), eventId.toString());
        eventStreamHub.publishQueueUpdate(eventId, new QueueStatsResponse(eventId, 0, 0));
    }

    private void deleteByPattern(String pattern) {
        List<String> toDelete = new ArrayList<>();
        ScanOptions options = ScanOptions.scanOptions().match(pattern).count(200).build();
        try (Cursor<String> cursor = redis.scan(options)) {
            while (cursor.hasNext()) {
                toDelete.add(cursor.next());
            }
        }
        if (!toDelete.isEmpty()) {
            redis.delete(toDelete);
        }
    }

    @Scheduled(fixedDelayString = "${rush.queue.promote-interval-ms:2000}")
    public void autoPromoteScheduled() {
        if (!properties.queue().autoPromoteEnabled()) {
            return;
        }
        Set<String> activeEvents = redis.opsForSet().members(activeEventsKey());
        if (activeEvents == null || activeEvents.isEmpty()) {
            return;
        }
        for (String eventIdStr : activeEvents) {
            try {
                promoteBatch(UUID.fromString(eventIdStr), properties.queue().promoteBatchSize());
            } catch (IllegalArgumentException ignored) {
                redis.opsForSet().remove(activeEventsKey(), eventIdStr);
            }
        }
    }

    private QueueStatusResponse buildStatus(UUID eventId, String userId, String state, Long position, String token) {
        QueueStatsResponse s = stats(eventId);
        long batchSize = Math.max(1, properties.queue().promoteBatchSize());
        long intervalSec = Math.max(1, properties.queue().promoteIntervalMs() / 1000L);
        long estWait = position == null ? 0 : ((position - 1) / batchSize + 1) * intervalSec;
        Instant exp = token == null ? null : tokenService.extractExpiry(token);
        if (token != null && exp == null) {
            exp = Instant.now(clock).plusSeconds(properties.admission().tokenTtlSeconds());
        }
        return new QueueStatusResponse(
                eventId,
                userId,
                state,
                position,
                s.waitingCount(),
                s.admittedCount(),
                estWait,
                token,
                exp
        );
    }

    private String getAdmittedToken(UUID eventId, String userId) {
        return redis.opsForValue().get(admittedUserKey(eventId, userId));
    }

    private long size(String key) {
        Long n = redis.opsForZSet().zCard(key);
        return n == null ? 0L : n;
    }

    private String waitingKey(UUID eventId) {
        return "rush:queue:" + eventId + ":waiting";
    }

    private String seqKey(UUID eventId) {
        return "rush:queue:" + eventId + ":seq";
    }

    private String admittedCounterKey(UUID eventId) {
        return "rush:queue:" + eventId + ":admitted_count";
    }

    private String admittedUserKey(UUID eventId, String userId) {
        return "rush:queue:" + eventId + ":admitted:" + userId;
    }

    private String activeEventsKey() {
        return "rush:queue:active_events";
    }
}
