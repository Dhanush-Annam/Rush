package com.rush.reservation;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Component;

import java.time.Duration;
import java.util.List;
import java.util.UUID;

/**
 * Atomic Redis fast-fail gate used by {@link HoldStrategy#REDIS_GATE_POSTGRES}.
 *
 * <p>Important invariant: Redis is NOT the source of truth for seat ownership.
 * It only sheds losing bursts before they acquire a PostgreSQL connection.
 * If Redis is unavailable, we fail open to PostgreSQL so correctness is preserved.
 */
@Component
public class RedisSeatGate {

    private static final Logger log = LoggerFactory.getLogger(RedisSeatGate.class);

    private static final DefaultRedisScript<Long> RELEASE_IF_MATCH_SCRIPT = new DefaultRedisScript<>("""
            if redis.call('get', KEYS[1]) == ARGV[1] then
                return redis.call('del', KEYS[1])
            else
                return 0
            end
            """, Long.class);

    private final StringRedisTemplate redis;

    public RedisSeatGate(StringRedisTemplate redis) {
        this.redis = redis;
    }

    public boolean tryAcquire(UUID eventId, UUID seatId, UUID holdToken, Duration ttl) {
        String key = seatLockKey(eventId, seatId);
        try {
            Boolean acquired = redis.opsForValue().setIfAbsent(key, holdToken.toString(), ttl);
            return Boolean.TRUE.equals(acquired);
        } catch (Exception ex) {
            // Fail open to PostgreSQL source of truth — never sacrifice availability or correctness.
            log.warn("Redis seat gate unavailable for key={}, falling through to PostgreSQL: {}", key, ex.getMessage());
            return true;
        }
    }

    public void release(UUID eventId, UUID seatId, UUID holdToken) {
        String key = seatLockKey(eventId, seatId);
        try {
            redis.execute(RELEASE_IF_MATCH_SCRIPT, List.of(key), holdToken.toString());
        } catch (Exception ex) {
            log.warn("Failed to release Redis seat gate key={}: {}", key, ex.getMessage());
        }
    }

    public void clear(UUID eventId, UUID seatId) {
        try {
            redis.delete(seatLockKey(eventId, seatId));
        } catch (Exception ex) {
            log.warn("Failed to delete Redis seat gate for event={} seat={}: {}", eventId, seatId, ex.getMessage());
        }
    }

    private String seatLockKey(UUID eventId, UUID seatId) {
        return "rush:seat-gate:" + eventId + ":" + seatId;
    }
}
