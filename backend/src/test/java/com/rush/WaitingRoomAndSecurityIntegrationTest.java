package com.rush;

import com.rush.common.ApiException;
import com.rush.queue.AdmissionTokenService;
import com.rush.queue.AdmissionTokenService.IssuedToken;
import com.rush.queue.RateLimiterService;
import com.rush.queue.RateLimiterService.RateLimitResult;
import com.rush.queue.WaitingRoomService;
import com.rush.queue.WaitingRoomService.PromotionResult;
import com.rush.queue.WaitingRoomService.QueueStatusResponse;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.test.context.TestPropertySource;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@SpringBootTest
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = {
        "rush.queue.auto-promote-enabled=false",
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class WaitingRoomAndSecurityIntegrationTest {

    private static final UUID EVENT_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID OTHER_EVENT_ID = UUID.fromString("22222222-2222-2222-2222-222222222222");

    @Autowired
    private WaitingRoomService waitingRoomService;

    @Autowired
    private AdmissionTokenService tokenService;

    @Autowired
    private RateLimiterService rateLimiterService;

    @Autowired
    private StringRedisTemplate redis;

    @BeforeEach
    void flushRedis() {
        redis.getConnectionFactory().getConnection().serverCommands().flushDb();
    }

    @Test
    void waitingRoomPreservesStrictFifoOrderAndIdempotentRejoin() {
        QueueStatusResponse u1 = waitingRoomService.join(EVENT_ID, "alice");
        QueueStatusResponse u2 = waitingRoomService.join(EVENT_ID, "bob");
        QueueStatusResponse u3 = waitingRoomService.join(EVENT_ID, "carol");
        QueueStatusResponse u2Again = waitingRoomService.join(EVENT_ID, "bob");

        assertThat(u1.position()).isEqualTo(1);
        assertThat(u2.position()).isEqualTo(2);
        assertThat(u3.position()).isEqualTo(3);
        assertThat(u2Again.position()).isEqualTo(2);
        assertThat(u3.queueSize()).isEqualTo(3);

        PromotionResult promoted = waitingRoomService.promoteBatch(EVENT_ID, 2);
        assertThat(promoted.promotedCount()).isEqualTo(2);
        assertThat(promoted.promotedUserIds()).containsExactly("alice", "bob");
        assertThat(promoted.remainingWaiting()).isEqualTo(1);

        QueueStatusResponse aliceStatus = waitingRoomService.status(EVENT_ID, "alice");
        assertThat(aliceStatus.status()).isEqualTo("ADMITTED");
        assertThat(aliceStatus.admissionToken()).isNotBlank();
        assertThatCode(() -> tokenService.verify(aliceStatus.admissionToken(), EVENT_ID, "alice"))
                .doesNotThrowAnyException();

        QueueStatusResponse carolStatus = waitingRoomService.status(EVENT_ID, "carol");
        assertThat(carolStatus.status()).isEqualTo("WAITING");
        assertThat(carolStatus.position()).isEqualTo(1);
    }

    @Test
    void admissionTokenRejectsMissingTamperedExpiredOrMismatchedTokens() {
        IssuedToken valid = tokenService.issue(EVENT_ID, "alice", 60);
        assertThatCode(() -> tokenService.verify(valid.token(), EVENT_ID, "alice")).doesNotThrowAnyException();

        // Missing token
        assertThatThrownBy(() -> tokenService.verify(null, EVENT_ID, "alice"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_REQUIRED");

        // Wrong user
        assertThatThrownBy(() -> tokenService.verify(valid.token(), EVENT_ID, "mallory"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_MISMATCH");

        // Wrong event
        assertThatThrownBy(() -> tokenService.verify(valid.token(), OTHER_EVENT_ID, "alice"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_MISMATCH");

        // Tampered signature
        String tampered = valid.token().substring(0, valid.token().length() - 2) + "xx";
        assertThatThrownBy(() -> tokenService.verify(tampered, EVENT_ID, "alice"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_INVALID");

        // Expired token
        IssuedToken expired = tokenService.issue(EVENT_ID, "alice", -5);
        assertThatThrownBy(() -> tokenService.verify(expired.token(), EVENT_ID, "alice"))
                .isInstanceOf(ApiException.class)
                .extracting("code").isEqualTo("ADMISSION_TOKEN_EXPIRED");
    }

    @Test
    void redisRateLimiterBlocksBurstOverThreshold() {
        String key = "test-burst-" + UUID.randomUUID();
        RateLimitResult r1 = rateLimiterService.check(key, 3, 10);
        RateLimitResult r2 = rateLimiterService.check(key, 3, 10);
        RateLimitResult r3 = rateLimiterService.check(key, 3, 10);
        RateLimitResult r4 = rateLimiterService.check(key, 3, 10);

        assertThat(r1.allowed()).isTrue();
        assertThat(r1.remaining()).isEqualTo(2);
        assertThat(r2.allowed()).isTrue();
        assertThat(r3.allowed()).isTrue();
        assertThat(r3.remaining()).isZero();
        assertThat(r4.allowed()).isFalse();
        assertThat(r4.retryAfterMs()).isPositive();
    }
}
