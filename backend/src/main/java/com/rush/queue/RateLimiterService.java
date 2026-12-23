package com.rush.queue;

import com.rush.config.RushProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * Atomic Redis rate limiter protecting reservation endpoints from burst flooding.
 * Uses a Lua script so INCR and PEXPIRE execute atomically with no orphaned keys.
 */
@Service
public class RateLimiterService {

    private static final Logger log = LoggerFactory.getLogger(RateLimiterService.class);

    private static final DefaultRedisScript<List> RATE_LIMIT_SCRIPT = new DefaultRedisScript<>("""
            local current = redis.call('INCR', KEYS[1])
            if current == 1 then
                redis.call('PEXPIRE', KEYS[1], ARGV[1])
            end
            local ttl = redis.call('PTTL', KEYS[1])
            return {current, ttl}
            """, List.class);

    private final StringRedisTemplate redis;
    private final RushProperties properties;

    public RateLimiterService(StringRedisTemplate redis, RushProperties properties) {
        this.redis = redis;
        this.properties = properties;
    }

    public record RateLimitResult(boolean allowed, int remaining, long retryAfterMs) {}

    public RateLimitResult check(String keySuffix) {
        return check(keySuffix, properties.rateLimit().maxRequests(), properties.rateLimit().windowSeconds());
    }

    @SuppressWarnings("unchecked")
    public RateLimitResult check(String keySuffix, int maxRequests, int windowSeconds) {
        if (!properties.rateLimit().enabled()) {
            return new RateLimitResult(true, maxRequests, 0);
        }
        String key = "rush:rl:" + keySuffix;
        long windowMs = windowSeconds * 1000L;
        try {
            List<Long> res = redis.execute(RATE_LIMIT_SCRIPT, List.of(key), String.valueOf(windowMs));
            if (res == null || res.size() < 2) {
                return new RateLimitResult(true, maxRequests, 0);
            }
            long current = res.get(0);
            long ttl = Math.max(0, res.get(1));
            boolean allowed = current <= maxRequests;
            int remaining = (int) Math.max(0, maxRequests - current);
            return new RateLimitResult(allowed, remaining, allowed ? 0 : ttl);
        } catch (Exception ex) {
            // Fail open so Redis blips don't cause total outage while PG remains authoritative.
            log.warn("Rate limiter unavailable for key={}: {}", key, ex.getMessage());
            return new RateLimitResult(true, maxRequests, 0);
        }
    }
}
