package com.rush.queue;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.event.EventRepository;
import com.rush.queue.AdmissionTokenService.IssuedToken;
import com.rush.stream.EventStreamHub;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataAccessException;
import org.springframework.data.redis.core.Cursor;
import org.springframework.data.redis.core.ScanOptions;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ZSetOperations.TypedTuple;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.time.Clock;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;

/**
 * Redis-backed FIFO virtual waiting room using a monotonic sequence counter + ZSET.
 *
 * <p><b>Arrival ordering guarantee:</b> FIFO order is assigned atomically inside Redis by
 * {@code JOIN_SCRIPT} ({@code INCR rush:queue:{eventId}:seq} + {@code ZADD NX}) at the moment
 * the server executes the script on the Redis instance — not from client wall-clock timestamps.
 * Re-joining while already {@code WAITING} or {@code ADMITTED} is idempotent and preserves the
 * existing queue position or active admission token.
 *
 * <p><b>Promotion &amp; recovery guarantee:</b> Promotion reads FIFO head candidates, signs
 * event/user-bound HMAC-SHA256 admission tokens in Java, and commits removal from the waiting
 * set, token storage with TTL, {@code admitted_count} increment, and conditional
 * {@code active_events} membership update in a single atomic Redis Lua script
 * ({@code PROMOTE_COMMIT_SCRIPT}).
 * <ul>
 *   <li>A worker crash before the Lua script executes leaves all candidates untouched at their
 *       exact FIFO positions with no lost users and no phantom {@code admitted_count}.</li>
 *   <li>A worker crash after the Lua script executes leaves promoted users safely
 *       {@code ADMITTED} with valid signed tokens and accurate counters, discoverable via
 *       {@code GET /api/events/{eventId}/queue/status}.</li>
 *   <li>Concurrent promoters serialize head-first in Redis; if another promoter advances the
 *       head first, the losing script aborts without popping/overwriting and retries from the
 *       current FIFO head.</li>
 * </ul>
 *
 * <p><b>Scope/caveat:</b> Guarantees hold for a single Redis instance (AOF persistence enabled
 * in {@code docker-compose.prod.yml}); Redis is not Raft-replicated across a crash prior to
 * AOF fsync, and PostgreSQL remains the sole authority for seat ownership.
 */
@Service
public class WaitingRoomService {

    private static final Logger log = LoggerFactory.getLogger(WaitingRoomService.class);
    private static final int MAX_COMMIT_BATCH_SIZE = 100;
    private static final int MAX_PROMOTE_RETRIES = 32;

    /**
     * Atomically checks admission status, preserves existing waiting rank (self-healing
     * active_events membership), enforces per-event queue capacity for new joiners,
     * appends the user with a strict monotonic sequence score, and refreshes key TTLs.
     *
     * <p>KEYS: [waitingKey, seqKey, admittedUserKey, activeEventsKey]
     * <p>ARGV: [eventId, userId, maxSize, keyTtlSeconds]
     */
    private static final DefaultRedisScript<List> JOIN_SCRIPT = new DefaultRedisScript<>("""
            local ttl = tonumber(ARGV[4])
            local existingToken = redis.call('GET', KEYS[3])
            if existingToken then
                return {'ADMITTED', existingToken}
            end
            local existingRank = redis.call('ZRANK', KEYS[1], ARGV[2])
            if existingRank then
                redis.call('SADD', KEYS[4], ARGV[1])
                redis.call('EXPIRE', KEYS[1], ttl)
                redis.call('EXPIRE', KEYS[2], ttl)
                return {'WAITING', tostring(existingRank + 1)}
            end
            local maxSize = tonumber(ARGV[3])
            local currentSize = redis.call('ZCARD', KEYS[1])
            if maxSize and maxSize > 0 and currentSize >= maxSize then
                return {'QUEUE_FULL', tostring(maxSize)}
            end
            local seq = redis.call('INCR', KEYS[2])
            redis.call('ZADD', KEYS[1], 'NX', seq, ARGV[2])
            redis.call('SADD', KEYS[4], ARGV[1])
            redis.call('EXPIRE', KEYS[1], ttl)
            redis.call('EXPIRE', KEYS[2], ttl)
            local newRank = redis.call('ZRANK', KEYS[1], ARGV[2])
            return {'WAITING', tostring(newRank + 1)}
            """, List.class);

    /**
     * Atomically validates head FIFO candidates (userId + sequence score), removes them from
     * the waiting ZSET, stores pre-signed HMAC admission tokens with TTL, increments the
     * admitted counter only for newly admitted users, refreshes queue key TTLs, and updates
     * active_events membership based on the resulting waiting ZCARD.
     *
     * <p>KEYS: [waitingKey, admittedCounterKey, activeEventsKey, admittedUserKey_1..n]
     * <p>ARGV: [eventId, ttlSeconds, keyTtlSeconds, n, (userId, expectedScore, signedToken)...]
     * <p>Returns: [promotedCount, conflictFlag, remainingWaiting, staleRemovedCount, promotedUserIds...]
     */
    private static final DefaultRedisScript<List> PROMOTE_COMMIT_SCRIPT = new DefaultRedisScript<>("""
            local keyTtl = tonumber(ARGV[3])
            local n = tonumber(ARGV[4])
            local ttl = tonumber(ARGV[2])
            local promoted = {}
            local stale = 0
            local conflict = 0

            for i = 1, n do
                local base = 4 + (i - 1) * 3
                local userId = ARGV[base + 1]
                local expectedScore = tonumber(ARGV[base + 2])
                local token = ARGV[base + 3]
                local admittedKey = KEYS[3 + i]

                local head = redis.call('ZRANGE', KEYS[1], 0, 0, 'WITHSCORES')
                if #head < 2 then
                    break
                end
                local headUser = head[1]
                local headScore = tonumber(head[2])
                if headUser ~= userId or headScore ~= expectedScore then
                    conflict = 1
                    break
                end

                local existingToken = redis.call('GET', admittedKey)
                redis.call('ZREM', KEYS[1], userId)
                if existingToken then
                    stale = stale + 1
                else
                    redis.call('SET', admittedKey, token, 'EX', ttl)
                    redis.call('INCR', KEYS[2])
                    redis.call('EXPIRE', KEYS[2], keyTtl)
                    table.insert(promoted, userId)
                end
            end

            local remaining = redis.call('ZCARD', KEYS[1])
            if remaining == 0 then
                redis.call('SREM', KEYS[3], ARGV[1])
            else
                redis.call('SADD', KEYS[3], ARGV[1])
                redis.call('EXPIRE', KEYS[1], keyTtl)
            end

            local result = { #promoted, conflict, remaining, stale }
            for i = 1, #promoted do
                table.insert(result, promoted[i])
            end
            return result
            """, List.class);

    /**
     * Atomically removes an event from active_events only if its waiting set is truly empty,
     * preventing a race with a concurrent join from stranding an active event.
     *
     * <p>KEYS: [waitingKey, activeEventsKey]
     * <p>ARGV: [eventId]
     */
    private static final DefaultRedisScript<Long> CLEANUP_ACTIVE_SCRIPT = new DefaultRedisScript<>("""
            local remaining = redis.call('ZCARD', KEYS[1])
            if remaining == 0 then
                redis.call('SREM', KEYS[2], ARGV[1])
            else
                redis.call('SADD', KEYS[2], ARGV[1])
            end
            return remaining
            """, Long.class);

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

    @SuppressWarnings("unchecked")
    public QueueStatusResponse join(UUID eventId, String userId) {
        ensureEventExists(eventId);
        int maxQueueSize = properties.queue().maxSizePerEvent() == null ? 5000 : properties.queue().maxSizePerEvent();
        int keyTtlSeconds = properties.queue().keyTtlSeconds() == null ? 86400 : properties.queue().keyTtlSeconds();
        List<Object> result = executeRedis(() -> redis.execute(
                JOIN_SCRIPT,
                List.of(waitingKey(eventId), seqKey(eventId), admittedUserKey(eventId, userId), activeEventsKey()),
                eventId.toString(),
                userId,
                String.valueOf(maxQueueSize),
                String.valueOf(keyTtlSeconds)
        ));
        if (result == null || result.size() < 2) {
            throw new IllegalStateException("Unexpected empty response from waiting-room join script");
        }
        String state = String.valueOf(result.get(0));
        String value = String.valueOf(result.get(1));
        if ("QUEUE_FULL".equals(state)) {
            throw ApiException.tooManyRequests(
                    "QUEUE_FULL",
                    "Waiting room is temporarily at capacity (" + value + "); please retry shortly"
            );
        }
        if ("ADMITTED".equals(state)) {
            return buildStatus(eventId, userId, "ADMITTED", null, value);
        }

        long position = Long.parseLong(value);
        eventStreamHub.publishQueueUpdate(eventId, stats(eventId));
        return buildStatus(eventId, userId, "WAITING", position, null);
    }

    public QueueStatusResponse status(UUID eventId, String userId) {
        String activeToken = executeRedis(() -> getAdmittedToken(eventId, userId));
        if (activeToken != null) {
            return buildStatus(eventId, userId, "ADMITTED", null, activeToken);
        }
        Long rank = executeRedis(() -> redis.opsForZSet().rank(waitingKey(eventId), userId));
        if (rank != null) {
            return buildStatus(eventId, userId, "WAITING", rank + 1, null);
        }
        return buildStatus(eventId, userId, "NOT_JOINED", null, null);
    }

    @SuppressWarnings("unchecked")
    public PromotionResult promoteBatch(UUID eventId, int count) {
        String waitingKey = waitingKey(eventId);
        if (count <= 0) {
            return new PromotionResult(eventId, 0, List.of(), executeRedis(() -> size(waitingKey)));
        }

        int ttlSeconds = Math.max(1, properties.admission().tokenTtlSeconds());
        int keyTtlSeconds = properties.queue().keyTtlSeconds() == null ? 86400 : properties.queue().keyTtlSeconds();
        String eventIdStr = eventId.toString();
        String counterKey = admittedCounterKey(eventId);
        String activeKey = activeEventsKey();

        List<String> promoted = new ArrayList<>();
        long remaining = 0L;
        int retries = 0;

        while (promoted.size() < count) {
            int chunkSize = Math.min(count - promoted.size(), MAX_COMMIT_BATCH_SIZE);
            Set<TypedTuple<String>> candidates = executeRedis(() ->
                    redis.opsForZSet().rangeWithScores(waitingKey, 0, chunkSize - 1));
            if (candidates == null || candidates.isEmpty()) {
                Long cleanedRemaining = executeRedis(() ->
                        redis.execute(CLEANUP_ACTIVE_SCRIPT, List.of(waitingKey, activeKey), eventIdStr));
                remaining = cleanedRemaining == null ? 0L : cleanedRemaining;
                break;
            }

            List<String> keys = new ArrayList<>(3 + candidates.size());
            keys.add(waitingKey);
            keys.add(counterKey);
            keys.add(activeKey);

            List<String> args = new ArrayList<>(4 + candidates.size() * 3);
            args.add(eventIdStr);
            args.add(String.valueOf(ttlSeconds));
            args.add(String.valueOf(keyTtlSeconds));

            int candidateCount = 0;
            List<String> candidateArgs = new ArrayList<>(candidates.size() * 3);
            for (TypedTuple<String> entry : candidates) {
                String userId = entry.getValue();
                Double score = entry.getScore();
                if (userId == null || score == null) {
                    continue;
                }
                IssuedToken issued = tokenService.issue(eventId, userId, ttlSeconds);
                keys.add(admittedUserKey(eventId, userId));
                candidateArgs.add(userId);
                candidateArgs.add(String.valueOf(score));
                candidateArgs.add(issued.token());
                candidateCount++;
            }

            if (candidateCount == 0) {
                Long cleanedRemaining = executeRedis(() ->
                        redis.execute(CLEANUP_ACTIVE_SCRIPT, List.of(waitingKey, activeKey), eventIdStr));
                remaining = cleanedRemaining == null ? 0L : cleanedRemaining;
                break;
            }

            args.add(String.valueOf(candidateCount));
            args.addAll(candidateArgs);

            List<Object> scriptResult = executeRedis(() ->
                    redis.execute(PROMOTE_COMMIT_SCRIPT, keys, args.toArray()));
            if (scriptResult == null || scriptResult.size() < 4) {
                throw new IllegalStateException("Unexpected response from waiting-room promote script");
            }

            int promotedInChunk = ((Number) scriptResult.get(0)).intValue();
            boolean conflict = ((Number) scriptResult.get(1)).longValue() == 1L;
            remaining = ((Number) scriptResult.get(2)).longValue();
            int staleRemoved = ((Number) scriptResult.get(3)).intValue();

            for (int i = 0; i < promotedInChunk; i++) {
                promoted.add(String.valueOf(scriptResult.get(4 + i)));
            }

            if (remaining == 0L) {
                break;
            }
            if (conflict && promotedInChunk == 0 && staleRemoved == 0) {
                retries++;
                if (retries >= MAX_PROMOTE_RETRIES) {
                    break;
                }
            } else if (promotedInChunk == 0 && staleRemoved == 0) {
                break;
            }
        }

        if (!promoted.isEmpty()) {
            eventStreamHub.publishQueueUpdate(eventId, stats(eventId));
        }

        return new PromotionResult(eventId, promoted.size(), promoted, remaining);
    }

    public QueueStatsResponse stats(UUID eventId) {
        long waiting = executeRedis(() -> size(waitingKey(eventId)));
        String admittedRaw = executeRedis(() -> redis.opsForValue().get(admittedCounterKey(eventId)));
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
        try {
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
        } catch (DataAccessException | ApiException ex) {
            log.warn("Waiting-room auto-promote skipped because Redis is unavailable: {}", ex.getMessage());
        }
    }

    private <T> T executeRedis(java.util.function.Supplier<T> action) {
        try {
            return action.get();
        } catch (DataAccessException ex) {
            log.warn("Waiting room unavailable (Redis error): {}", ex.getMessage());
            throw ApiException.serviceUnavailable(
                    "QUEUE_UNAVAILABLE",
                    "Waiting room temporarily unavailable; please retry"
            );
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
