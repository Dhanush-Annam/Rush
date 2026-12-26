package com.rush.queue;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;
import org.springframework.stereotype.Service;

import java.util.List;

/**
 * Atomic Redis rate limiter protecting reservation and authentication endpoints from burst flooding.
 * Uses a Lua script so INCR and PEXPIRE execute atomically with no orphaned keys.
 */
@Service
public class RateLimiterService {

    private static final Logger log = LoggerFactory.getLogger(RateLimiterService.class);

    private static final int MAX_KEY_SUFFIX_LEN = 200;

    private static final DefaultRedisScript<List> RATE_LIMIT_SCRIPT = new DefaultRedisScript<>("""
            local current = redis.call('INCR', KEYS[1])
            if current == 1 or redis.call('PTTL', KEYS[1]) < 0 then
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
        return check(keySuffix, properties.rateLimit().maxRequests(), properties.rateLimit().windowSeconds(), false);
    }

    public RateLimitResult check(String keySuffix, int maxRequests, int windowSeconds) {
        return check(keySuffix, maxRequests, windowSeconds, false);
    }

    public RateLimitResult checkStrict(String keySuffix, int maxRequests, int windowSeconds) {
        return check(keySuffix, maxRequests, windowSeconds, Boolean.TRUE.equals(properties.security().rateLimitFailClosed()));
    }

    @SuppressWarnings("unchecked")
    public RateLimitResult check(String keySuffix, int maxRequests, int windowSeconds, boolean failClosed) {
        if (!properties.rateLimit().enabled()) {
            return new RateLimitResult(true, maxRequests, 0);
        }
        String safeSuffix = (keySuffix == null || keySuffix.isBlank()) ? "unknown" : keySuffix.trim();
        if (safeSuffix.length() > MAX_KEY_SUFFIX_LEN) {
            safeSuffix = safeSuffix.substring(0, MAX_KEY_SUFFIX_LEN);
        }
        String key = "rush:rl:" + safeSuffix;
        long windowMs = windowSeconds * 1000L;
        try {
            List<Long> res = redis.execute(RATE_LIMIT_SCRIPT, List.of(key), String.valueOf(windowMs));
            if (res == null || res.size() < 2) {
                if (failClosed) {
                    throw ApiException.serviceUnavailable(
                            "RATE_LIMIT_UNAVAILABLE",
                            "Rate limiting service temporarily unavailable; please retry"
                    );
                }
                return new RateLimitResult(true, maxRequests, 0);
            }
            long current = res.get(0);
            long ttl = Math.max(0, res.get(1));
            boolean allowed = current <= maxRequests;
            int remaining = (int) Math.max(0, maxRequests - current);
            return new RateLimitResult(allowed, remaining, allowed ? 0 : ttl);
        } catch (ApiException ex) {
            throw ex;
        } catch (Exception ex) {
            if (failClosed) {
                log.warn("Rate limiter unavailable (failing closed) for keyPrefix={}: {}", keyPrefix(key), ex.getMessage());
                throw ApiException.serviceUnavailable(
                        "RATE_LIMIT_UNAVAILABLE",
                        "Rate limiting service temporarily unavailable; please retry"
                );
            }
            // Fail open on non-auth fast-path so Redis blips don't block PG-backed seat holds.
            log.warn("Rate limiter unavailable (failing open) for keyPrefix={}: {}", keyPrefix(key), ex.getMessage());
            return new RateLimitResult(true, maxRequests, 0);
        }
    }

    private String keyPrefix(String key) {
        int idx = key.indexOf(':', "rush:rl:".length());
        return idx > 0 ? key.substring(0, idx) : key;
    }
}
