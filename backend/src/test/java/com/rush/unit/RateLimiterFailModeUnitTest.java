package com.rush.unit;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.queue.RateLimiterService;
import com.rush.reservation.HoldStrategy;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.RedisScript;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class RateLimiterFailModeUnitTest {

    @SuppressWarnings("unchecked")
    @Test
    void failsClosedForAbuseSensitiveChecksAndFailsOpenForNonStrictFastPath() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        when(redis.execute(any(RedisScript.class), anyList(), any()))
                .thenThrow(new RedisConnectionFailureException("redis down"));

        RushProperties props = new RushProperties(
                new RushProperties.Hold(120, HoldStrategy.POSTGRES_CONDITIONAL, 4, true),
                new RushProperties.Reaper(true, 2000, 200),
                new RushProperties.Outbox(true, 500, 50, 5),
                new RushProperties.Admission("7a4e91c3d82b0f65a1e4c928374650fa8b2c1d9e0f3a4b5c6d7e8f9012a3b4c5", 300, true),
                new RushProperties.Queue(true, 2000, 20),
                new RushProperties.RateLimit(true, 30, 10),
                new RushProperties.Security(
                        "f1e2d3c4b5a697887766554433221100fedcba9876543210abcdef1234567890",
                        "9c3f8a1b2e4d6c7a8b9d0e1f2a3c4b5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b",
                        true,
                        true,
                        true,
                        List.of()
                ),
                new RushProperties.Chaos(false),
                new RushProperties.DemoCheckout(true),
                new RushProperties.Cors(List.of("https://rush.example.com")),
                false
        );

        RateLimiterService limiter = new RateLimiterService(redis, props);

        assertThatThrownBy(() -> limiter.checkStrict("login:ip:1.2.3.4", 10, 60))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("RATE_LIMIT_UNAVAILABLE");

        // Non-strict fast-path still fails open so PG remains source of truth for holds.
        assertThat(limiter.check("hold:evt:user").allowed()).isTrue();
    }
}
