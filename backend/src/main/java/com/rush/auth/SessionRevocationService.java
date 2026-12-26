package com.rush.auth;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.time.Duration;

/**
 * Redis-backed revocation denylist for issued session token IDs ({@code jti}).
 *
 * <p>Every entry is stored strictly with a TTL equal to the token's remaining lifetime
 * so revoked-session keys expire automatically and cannot grow unboundedly.
 */
@Service
public class SessionRevocationService {

    private static final Logger log = LoggerFactory.getLogger(SessionRevocationService.class);
    private static final String KEY_PREFIX = "rush:auth:revoked:";

    private final StringRedisTemplate redis;
    private final RushProperties properties;

    public SessionRevocationService(StringRedisTemplate redis, RushProperties properties) {
        this.redis = redis;
        this.properties = properties;
    }

    public void revoke(String jti, long remainingSeconds) {
        if (jti == null || jti.isBlank() || remainingSeconds <= 0) {
            return;
        }
        String key = KEY_PREFIX + jti;
        Duration ttl = Duration.ofSeconds(Math.min(remainingSeconds, 86_400L));
        try {
            redis.opsForValue().set(key, "1", ttl);
        } catch (Exception ex) {
            log.warn("Failed to persist session revocation in Redis (failClosed={}): {}",
                    isFailClosed(), ex.getMessage());
            if (isFailClosed()) {
                throw ApiException.serviceUnavailable(
                        "AUTH_REVOCATION_UNAVAILABLE",
                        "Unable to complete logout right now; please retry"
                );
            }
        }
    }

    public boolean isRevoked(String jti) {
        if (jti == null || jti.isBlank()) {
            return false;
        }
        try {
            return Boolean.TRUE.equals(redis.hasKey(KEY_PREFIX + jti));
        } catch (Exception ex) {
            log.warn("Session revocation check unavailable in Redis (failClosed={}): {}",
                    isFailClosed(), ex.getMessage());
            if (isFailClosed()) {
                throw ApiException.serviceUnavailable(
                        "AUTH_REVOCATION_UNAVAILABLE",
                        "Authentication verification temporarily unavailable; please retry"
                );
            }
            return false;
        }
    }

    private boolean isFailClosed() {
        return Boolean.TRUE.equals(properties.security().rateLimitFailClosed());
    }
}
