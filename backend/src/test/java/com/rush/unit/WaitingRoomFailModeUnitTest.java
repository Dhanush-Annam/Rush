package com.rush.unit;

import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.event.EventRepository;
import com.rush.queue.AdmissionTokenService;
import com.rush.queue.WaitingRoomService;
import com.rush.reservation.HoldStrategy;
import com.rush.stream.EventStreamHub;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.RedisConnectionFailureException;
import org.springframework.data.redis.core.SetOperations;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ZSetOperations;
import org.springframework.data.redis.core.script.RedisScript;

import java.time.Clock;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class WaitingRoomFailModeUnitTest {

    @SuppressWarnings("unchecked")
    @Test
    void returnsServiceUnavailableWhenRedisIsDownAndAutoPromoteDoesNotThrow() {
        StringRedisTemplate redis = mock(StringRedisTemplate.class);
        ZSetOperations<String, String> zset = mock(ZSetOperations.class);
        SetOperations<String, String> setOps = mock(SetOperations.class);
        EventRepository eventRepository = mock(EventRepository.class);
        AdmissionTokenService tokenService = mock(AdmissionTokenService.class);
        EventStreamHub streamHub = mock(EventStreamHub.class);

        UUID eventId = UUID.randomUUID();
        when(eventRepository.findMaxSeatsPerUser(eventId)).thenReturn(Optional.of(4));
        when(redis.execute(any(RedisScript.class), anyList(), any(), any(), any(), any()))
                .thenThrow(new RedisConnectionFailureException("redis down"));
        when(redis.opsForZSet()).thenReturn(zset);
        when(zset.zCard(anyString())).thenThrow(new RedisConnectionFailureException("redis down"));
        when(zset.rangeWithScores(anyString(), any(Long.class), any(Long.class)))
                .thenThrow(new RedisConnectionFailureException("redis down"));
        when(redis.opsForValue()).thenThrow(new RedisConnectionFailureException("redis down"));
        when(redis.opsForSet()).thenReturn(setOps);
        when(setOps.members(anyString())).thenThrow(new RedisConnectionFailureException("redis down"));

        RushProperties props = new RushProperties(
                new RushProperties.Hold(120, HoldStrategy.POSTGRES_CONDITIONAL, 4, true),
                new RushProperties.Reaper(true, 2000, 200),
                new RushProperties.Outbox(true, 500, 50, 5),
                new RushProperties.Admission("7a4e91c3d82b0f65a1e4c928374650fa8b2c1d9e0f3a4b5c6d7e8f9012a3b4c5", 300, true),
                new RushProperties.Queue(true, 2000, 20, 5000, 86400),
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
                null,
                false
        );

        WaitingRoomService service = new WaitingRoomService(
                redis, tokenService, streamHub, eventRepository, props, Clock.systemUTC());

        assertThatThrownBy(() -> service.join(eventId, "user-1"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("QUEUE_UNAVAILABLE");

        assertThatThrownBy(() -> service.status(eventId, "user-1"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("QUEUE_UNAVAILABLE");

        assertThatThrownBy(() -> service.stats(eventId))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("QUEUE_UNAVAILABLE");

        assertThatThrownBy(() -> service.promoteBatch(eventId, 5))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("QUEUE_UNAVAILABLE");

        assertThatCode(service::autoPromoteScheduled).doesNotThrowAnyException();
    }
}
