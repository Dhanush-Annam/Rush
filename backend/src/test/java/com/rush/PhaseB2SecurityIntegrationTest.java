package com.rush;

import com.rush.auth.AuthService;
import com.rush.auth.AuthService.AuthResponse;
import com.rush.auth.AuthService.RegisterRequest;
import com.rush.auth.CsrfProtectionFilter;
import com.rush.auth.SessionCookieService;
import com.rush.common.RequestCorrelationFilter;
import com.rush.common.SecurityHeadersFilter;
import com.rush.queue.RateLimiterService;
import com.rush.stream.EventStreamHub;
import jakarta.servlet.http.Cookie;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * End-to-end Phase B2 hardening verification against real PostgreSQL 17 and Redis 7
 * (Testcontainers): HttpOnly/SameSite/Secure cookies, CSRF Origin + double-submit token,
 * Redis-backed jti revocation on logout, SSE bounds & unknown event rejection, HTTP input
 * validation & pagination, and Redis TTL guarantees.
 */
@SpringBootTest
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = {
        "rush.admission.secret=7a4e91c3d82b0f65a1e4c928374650fa8b2c1d9e0f3a4b5c6d7e8f9012a3b4c5",
        "rush.admission.enforce=true",
        "rush.security.session-secret=f1e2d3c4b5a697887766554433221100fedcba9876543210abcdef1234567890",
        "rush.security.webhook-secret=9c3f8a1b2e4d6c7a8b9d0e1f2a3c4b5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b",
        "rush.security.enforce-auth=true",
        "rush.security.enforce-webhook-signature=true",
        "rush.security.rate-limit-fail-closed=true",
        "rush.security.cookie-secure=true",
        "rush.security.session-ttl-seconds=3600",
        "rush.sse.max-connections=10",
        "rush.sse.max-connections-per-ip=2",
        "rush.sse.max-connections-per-event=5",
        "rush.sse.connect-rate-limit-max=5",
        "rush.sse.connect-rate-limit-window-seconds=30",
        "rush.sse.emitter-timeout-ms=30000",
        "rush.queue.max-size-per-event=10",
        "rush.queue.key-ttl-seconds=600",
        "rush.chaos.enabled=false",
        "rush.seed-demo-users=false",
        "rush.queue.auto-promote-enabled=false",
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class PhaseB2SecurityIntegrationTest {

    private static final UUID ARENA_EVENT_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Autowired
    private WebApplicationContext wac;
    @Autowired
    private RequestCorrelationFilter correlationFilter;
    @Autowired
    private CsrfProtectionFilter csrfProtectionFilter;
    @Autowired
    private SecurityHeadersFilter securityHeadersFilter;
    @Autowired
    private AuthService authService;
    @Autowired
    private EventStreamHub eventStreamHub;
    @Autowired
    private RateLimiterService rateLimiterService;
    @Autowired
    private StringRedisTemplate redis;
    @Autowired
    private JdbcTemplate jdbc;

    private MockMvc mockMvc;

    @BeforeEach
    void setup() {
        mockMvc = MockMvcBuilders.webAppContextSetup(wac)
                .addFilters(correlationFilter, csrfProtectionFilter, securityHeadersFilter)
                .build();
        redis.getConnectionFactory().getConnection().serverCommands().flushDb();
    }

    @Test
    void cookieSessionSetsSecurityAttributesEnforcesCsrfAndRevokesOnLogout() throws Exception {
        String email = "cookie-" + UUID.randomUUID().toString().substring(0, 6) + "@rush.local";
        MvcResult regRes = mockMvc.perform(post("/api/auth/register")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"email":"%s","displayName":"Cookie User","password":"StrongPass#2026"}
                                """.formatted(email)))
                .andExpect(status().isCreated())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andReturn();

        List<String> setCookies = regRes.getResponse().getHeaders(HttpHeaders.SET_COOKIE);
        String sessionCookieHeader = setCookies.stream().filter(c -> c.startsWith(SessionCookieService.SESSION_COOKIE + "=")).findFirst().orElseThrow();
        String csrfCookieHeader = setCookies.stream().filter(c -> c.startsWith(SessionCookieService.CSRF_COOKIE + "=")).findFirst().orElseThrow();

        assertThat(sessionCookieHeader)
                .contains("HttpOnly")
                .contains("SameSite=Lax")
                .contains("Secure")
                .contains("Path=/")
                .contains("Max-Age=3600");
        assertThat(csrfCookieHeader)
                .doesNotContain("HttpOnly")
                .contains("SameSite=Lax")
                .contains("Secure");

        Cookie sessionCookie = regRes.getResponse().getCookie(SessionCookieService.SESSION_COOKIE);
        Cookie csrfCookie = regRes.getResponse().getCookie(SessionCookieService.CSRF_COOKIE);
        assertThat(sessionCookie).isNotNull();
        assertThat(csrfCookie).isNotNull();

        // GET /api/auth/me works solely via HttpOnly cookie
        mockMvc.perform(get("/api/auth/me")
                        .cookie(sessionCookie, csrfCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.email").value(email));

        // USER cookie cannot access admin-only endpoints
        mockMvc.perform(get("/api/ops/system")
                        .cookie(sessionCookie, csrfCookie))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("ADMIN_REQUIRED"));

        // Cookie state-changing call with mismatched Origin -> 403 CSRF_ORIGIN_MISMATCH
        mockMvc.perform(post("/api/auth/logout")
                        .header("Origin", "https://evil.example")
                        .header(SessionCookieService.CSRF_HEADER, csrfCookie.getValue())
                        .cookie(sessionCookie, csrfCookie))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("CSRF_ORIGIN_MISMATCH"));

        // Cookie state-changing call with missing Origin -> 403 CSRF_ORIGIN_MISMATCH
        mockMvc.perform(post("/api/auth/logout")
                        .header(SessionCookieService.CSRF_HEADER, csrfCookie.getValue())
                        .cookie(sessionCookie, csrfCookie))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("CSRF_ORIGIN_MISMATCH"));

        // Cookie state-changing call with wrong CSRF token -> 403 CSRF_TOKEN_INVALID
        mockMvc.perform(post("/api/auth/logout")
                        .header("Origin", "http://localhost")
                        .header(SessionCookieService.CSRF_HEADER, "wrong-csrf-token")
                        .cookie(sessionCookie, csrfCookie))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("CSRF_TOKEN_INVALID"));

        // Valid logout with matching Origin + CSRF header revokes jti in Redis and clears cookies
        MvcResult logoutRes = mockMvc.perform(post("/api/auth/logout")
                        .header("Origin", "http://localhost")
                        .header(SessionCookieService.CSRF_HEADER, csrfCookie.getValue())
                        .cookie(sessionCookie, csrfCookie))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("logged_out"))
                .andReturn();

        List<String> cleared = logoutRes.getResponse().getHeaders(HttpHeaders.SET_COOKIE);
        assertThat(cleared).anyMatch(c -> c.startsWith("rush_session=;") && c.contains("Max-Age=0"));
        assertThat(cleared).anyMatch(c -> c.startsWith("rush_csrf=;") && c.contains("Max-Age=0"));

        // Replaying the revoked session cookie OR explicit bearer token is rejected with 401 AUTH_TOKEN_REVOKED
        mockMvc.perform(get("/api/auth/me").cookie(sessionCookie, csrfCookie))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_TOKEN_REVOKED"));

        mockMvc.perform(get("/api/auth/me").header("Authorization", "Bearer " + sessionCookie.getValue()))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("AUTH_TOKEN_REVOKED"));

        // Explicit Bearer client works without CSRF headers on state-changing routes
        AuthResponse bearerLogin = authService.login(new AuthService.LoginRequest(email, "StrongPass#2026"));
        mockMvc.perform(post("/api/auth/logout")
                        .header("Authorization", "Bearer " + bearerLogin.token()))
                .andExpect(status().isOk());
    }

    @Test
    void sseRejectsUnknownEventIdsAndRateLimitsRepeatedConnectionAttempts() throws Exception {
        // Valid event stream starts async response with anti-buffering headers and finite lifetime
        MvcResult validStream = mockMvc.perform(get("/api/events/{id}/stream", ARENA_EVENT_ID))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.request().asyncStarted())
                .andExpect(header().string("Cache-Control", "no-cache, no-transform"))
                .andExpect(header().string("X-Accel-Buffering", "no"))
                .andReturn();
        assertThat(eventStreamHub.subscriberCount(ARENA_EVENT_ID)).isEqualTo(1);
        // Clear RL bucket for clean unknown-event & rate-limit probe test
        redis.getConnectionFactory().getConnection().serverCommands().flushDb();

        int beforeEvents = eventStreamHub.trackedEventCount();
        int beforeSubs = eventStreamHub.totalSubscriberCount();

        // Unknown random UUIDs -> 404 without allocating buckets
        mockMvc.perform(get("/api/events/{id}/stream", UUID.randomUUID()))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.code").value("EVENT_NOT_FOUND"));
        assertThat(eventStreamHub.trackedEventCount()).isEqualTo(beforeEvents);
        assertThat(eventStreamHub.totalSubscriberCount()).isEqualTo(beforeSubs);

        // Next 4 probes succeed in hitting 404 (total 5 = connect-rate-limit-max), 6th gets 429 even with spoofed X-Forwarded-For
        int lastStatus = 0;
        for (int i = 0; i < 6; i++) {
            MvcResult r = mockMvc.perform(get("/api/events/{id}/stream", UUID.randomUUID())
                            .header("X-Forwarded-For", "198.51.100." + (i + 1)))
                    .andReturn();
            lastStatus = r.getResponse().getStatus();
            if (lastStatus == 429) {
                break;
            }
        }
        assertThat(lastStatus).isEqualTo(429);
    }

    @Test
    void validatesHttpBoundsPaginationQueueCapacityAndRedisTtls() throws Exception {
        AuthResponse user1 = register("bound1");
        AuthResponse user2 = register("bound2");
        AuthResponse user3 = register("bound3");

        // Pagination bounds
        mockMvc.perform(get("/api/events").param("limit", "1").param("offset", "0"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.length()").value(1));
        mockMvc.perform(get("/api/events").param("limit", "9999").param("offset", "-10"))
                .andExpect(status().isOk());

        // Oversized userId on hold endpoint -> 400
        String tooLongUser = "u".repeat(120);
        mockMvc.perform(post("/api/reservations/holds")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + user1.token())
                        .content("""
                                {"eventId":"%s","seatId":"%s","userId":"%s"}
                                """.formatted(ARENA_EVENT_ID, UUID.randomUUID(), tooLongUser)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));

        // Oversized/blank userId on tickets & queue status -> 400
        mockMvc.perform(get("/api/tickets")
                        .param("userId", tooLongUser)
                        .header("Authorization", "Bearer " + user1.token()))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_PARAMETER"));

        mockMvc.perform(get("/api/events/{id}/queue/status", ARENA_EVENT_ID)
                        .param("userId", "   ")
                        .header("Authorization", "Bearer " + user1.token()))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("INVALID_PARAMETER"));

        // Oversized webhook body (>16KB) -> 413
        String hugeBody = "x".repeat(20_000);
        mockMvc.perform(post("/api/payments/webhook")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(hugeBody))
                .andExpect(status().isContentTooLarge())
                .andExpect(jsonPath("$.code").value("PAYLOAD_TOO_LARGE"));

        // Oversized Idempotency-Key -> 400
        mockMvc.perform(post("/api/payments/webhook")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Idempotency-Key", "k".repeat(200))
                        .content("{}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("VALIDATION_ERROR"));

        // Queue capacity (10) + TTLs + no-store header on status
        for (int i = 0; i < 10; i++) {
            AuthResponse qUser = (i == 0) ? user1 : (i == 1) ? user2 : register("qfill" + i);
            mockMvc.perform(post("/api/events/{id}/queue/join", ARENA_EVENT_ID)
                            .contentType(MediaType.APPLICATION_JSON)
                            .header("Authorization", "Bearer " + qUser.token())
                            .content("{\"userId\":\"" + qUser.user().email() + "\"}"))
                    .andExpect(status().isOk())
                    .andExpect(header().string("Cache-Control", "no-store"));
        }

        // Existing user re-join still succeeds idempotently when queue is full
        mockMvc.perform(post("/api/events/{id}/queue/join", ARENA_EVENT_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + user1.token())
                        .content("{\"userId\":\"" + user1.user().email() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.position").value(1));

        // 11th distinct user rejected with 429 QUEUE_FULL
        mockMvc.perform(post("/api/events/{id}/queue/join", ARENA_EVENT_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + user3.token())
                        .content("{\"userId\":\"" + user3.user().email() + "\"}"))
                .andExpect(status().isTooManyRequests())
                .andExpect(jsonPath("$.code").value("QUEUE_FULL"));

        Long waitingTtl = redis.getExpire("rush:queue:" + ARENA_EVENT_ID + ":waiting");
        Long seqTtl = redis.getExpire("rush:queue:" + ARENA_EVENT_ID + ":seq");
        assertThat(waitingTtl).isNotNull().isGreaterThan(0L).isLessThanOrEqualTo(600L);
        assertThat(seqTtl).isNotNull().isGreaterThan(0L).isLessThanOrEqualTo(600L);

        // Queue status sets Cache-Control: no-store
        mockMvc.perform(get("/api/events/{id}/queue/status", ARENA_EVENT_ID)
                        .param("userId", user1.user().email())
                        .header("Authorization", "Bearer " + user1.token()))
                .andExpect(status().isOk())
                .andExpect(header().string("Cache-Control", "no-store"));

        // RateLimiter heals a pre-existing key missing a TTL
        redis.opsForValue().set("rush:rl:orphan-key", "1");
        assertThat(redis.getExpire("rush:rl:orphan-key")).isEqualTo(-1L);
        rateLimiterService.check("orphan-key", 10, 30);
        assertThat(redis.getExpire("rush:rl:orphan-key")).isNotNull().isGreaterThan(0L).isLessThanOrEqualTo(30L);
    }

    private AuthResponse register(String prefix) {
        String email = prefix + "-" + UUID.randomUUID().toString().substring(0, 6) + "@rush.local";
        return authService.register(new RegisterRequest(email, prefix, "StrongPass#2026"));
    }
}
