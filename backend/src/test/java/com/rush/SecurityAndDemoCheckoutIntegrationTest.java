package com.rush;

import com.rush.auth.AuthService;
import com.rush.auth.AuthService.AuthResponse;
import com.rush.auth.AuthService.RegisterRequest;
import com.rush.common.RequestCorrelationFilter;
import com.rush.common.SecurityHeadersFilter;
import com.rush.outbox.OutboxWorker;
import com.rush.payment.PaymentWebhookSignatureService;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.time.Instant;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * End-to-end strict-security HTTP integration test against real PostgreSQL 17 and Redis 7
 * (Testcontainers): enforces auth, waiting-room admission, HMAC webhooks, isolated demo
 * checkout ownership, idempotent replays, state-machine guards, header hygiene, and
 * forged X-Forwarded-For resistance.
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
        "rush.chaos.enabled=false",
        "rush.demo-checkout.enabled=true",
        "rush.seed-demo-users=false",
        "rush.queue.auto-promote-enabled=false",
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class SecurityAndDemoCheckoutIntegrationTest {

    private static final UUID ARENA_EVENT_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Autowired
    private WebApplicationContext wac;
    @Autowired
    private RequestCorrelationFilter correlationFilter;
    @Autowired
    private SecurityHeadersFilter securityHeadersFilter;
    @Autowired
    private AuthService authService;
    @Autowired
    private PaymentWebhookSignatureService webhookSignatureService;
    @Autowired
    private OutboxWorker outboxWorker;
    @Autowired
    private JdbcTemplate jdbc;
    @Autowired
    private StringRedisTemplate redis;
    @Autowired
    private ObjectMapper objectMapper;

    private MockMvc mockMvc;

    @BeforeEach
    void setup() {
        mockMvc = MockMvcBuilders.webAppContextSetup(wac)
                .addFilters(correlationFilter, securityHeadersFilter)
                .build();
        jdbc.execute("DELETE FROM outbox_events");
        jdbc.execute("DELETE FROM idempotency_keys");
        jdbc.execute("DELETE FROM tickets");
        jdbc.execute("DELETE FROM payments");
        jdbc.execute("DELETE FROM reservations");
        jdbc.execute("UPDATE seats SET status = 'AVAILABLE', hold_token = NULL, held_by = NULL, held_until = NULL, version = 0");
        redis.getConnectionFactory().getConnection().serverCommands().flushDb();
    }

    @Test
    void unsignedAndTamperedWebhooksRejectedWhileValidSignedWebhookConfirms() throws Exception {
        AuthResponse alice = register("alice");
        String admissionToken = admitUser(alice);
        UUID seatId = findSeat(0);

        HoldInfo hold = holdSeat(alice, seatId, admissionToken);

        String body = """
                {"reservationId":"%s","holdToken":"%s","userId":"%s","providerPaymentId":"psp-%s","succeed":true,"crashAfterCommit":false}
                """.formatted(hold.reservationId(), hold.holdToken(), alice.user().email(), hold.reservationId()).trim();

        // Missing signature -> 401
        mockMvc.perform(post("/api/payments/webhook")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.code").value("WEBHOOK_SIGNATURE_MISSING"));

        // Tampered signature -> 401
        mockMvc.perform(post("/api/payments/webhook")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Rush-Signature", "t=" + Instant.now().getEpochSecond() + ",v1=deadbeef")
                        .content(body))
                .andExpect(status().isUnauthorized())
                .andExpect(jsonPath("$.code").value("WEBHOOK_SIGNATURE_INVALID"));

        // Valid signed webhook -> 200
        String sig = webhookSignatureService.sign(Instant.now().getEpochSecond(), body);
        mockMvc.perform(post("/api/payments/webhook")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Rush-Signature", sig)
                        .header("Idempotency-Key", "psp-" + hold.reservationId())
                        .content(body))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.reservationStatus").value("CONFIRMED"));

        // Late failure webhook after CONFIRMED must NOT overwrite reservation or release seat
        String failBody = """
                {"reservationId":"%s","holdToken":"%s","userId":"%s","providerPaymentId":"psp-late-fail-%s","succeed":false,"failureReason":"LATE_DECLINE","crashAfterCommit":false}
                """.formatted(hold.reservationId(), hold.holdToken(), alice.user().email(), hold.reservationId()).trim();
        String failSig = webhookSignatureService.sign(Instant.now().getEpochSecond(), failBody);
        mockMvc.perform(post("/api/payments/webhook")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("X-Rush-Signature", failSig)
                        .header("Idempotency-Key", "psp-late-fail-" + hold.reservationId())
                        .content(failBody))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("INVALID_RESERVATION_STATE"));

        assertThat(jdbc.queryForObject("SELECT status FROM seats WHERE id = ?", String.class, seatId)).isEqualTo("BOOKED");
        assertThat(jdbc.queryForObject("SELECT status FROM reservations WHERE id = ?", String.class, hold.reservationId())).isEqualTo("CONFIRMED");
    }

    @Test
    void demoCheckoutRequiresAuthAndStrictSelfOwnershipAndReplaysIdempotently() throws Exception {
        // Unauthenticated even for random reservation ID -> 401 (no enumeration)
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"reservationId\":\"" + UUID.randomUUID() + "\",\"holdToken\":\"" + UUID.randomUUID() + "\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.code").value("AUTH_REQUIRED"));

        AuthResponse alice = register("alice-dc");
        AuthResponse bob = register("bob-dc");
        AuthResponse admin = register("admin-dc");
        jdbc.update("UPDATE users SET role = 'ADMIN' WHERE id = ?", admin.user().id());
        AuthResponse adminToken = authService.login(new AuthService.LoginRequest(admin.user().email(), "StrongPass#2026"));

        String aliceAdmission = admitUser(alice);
        HoldInfo hold = holdSeat(alice, findSeat(1), aliceAdmission);

        String payload = "{\"reservationId\":\"" + hold.reservationId() + "\",\"holdToken\":\"" + hold.holdToken() + "\"}";

        // Cross-user USER -> 403
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + bob.token())
                        .content(payload))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN_RESOURCE"));

        // Cross-user ADMIN -> 403 (strict self-ownership on demo checkout)
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + adminToken.token())
                        .content(payload))
                .andExpect(status().isForbidden())
                .andExpect(jsonPath("$.code").value("FORBIDDEN_RESOURCE"));

        // Owner confirms -> 200 simulated=true, replayed=false
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + alice.token())
                        .content(payload))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.simulated").value(true))
                .andExpect(jsonPath("$.replayed").value(false))
                .andExpect(jsonPath("$.reservationStatus").value("CONFIRMED"));

        // Duplicate call -> idempotent replay
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + alice.token())
                        .content(payload))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.replayed").value(true))
                .andExpect(jsonPath("$.reservationStatus").value("CONFIRMED"));

        // Conflicting outcome replay with different Idempotency-Key -> 422
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + alice.token())
                        .header("Idempotency-Key", "different-key-" + UUID.randomUUID())
                        .content("{\"reservationId\":\"" + hold.reservationId() + "\",\"holdToken\":\"" + hold.holdToken() + "\",\"simulateDecline\":true}"))
                .andExpect(status().isUnprocessableContent())
                .andExpect(jsonPath("$.code").value("IDEMPOTENCY_KEY_REUSED"));

        outboxWorker.processBatch();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM payments WHERE reservation_id = ?", Integer.class, hold.reservationId())).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM tickets WHERE reservation_id = ?", Integer.class, hold.reservationId())).isEqualTo(1);
    }

    @Test
    void demoCheckoutDeclineReleasesSeatAndAdmissionTokenIsStrictlyEnforced() throws Exception {
        AuthResponse user = register("decline-user");
        UUID seatId = findSeat(2);

        // Missing admission token -> 401
        mockMvc.perform(post("/api/reservations/holds")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + user.token())
                        .content("{\"eventId\":\"" + ARENA_EVENT_ID + "\",\"seatId\":\"" + seatId + "\",\"userId\":\"" + user.user().email() + "\",\"strategy\":\"POSTGRES_CONDITIONAL\"}"))
                .andExpect(status().isUnauthorized())
                .andExpect(header().string("Cache-Control", "no-store"))
                .andExpect(jsonPath("$.code").value("ADMISSION_TOKEN_REQUIRED"));

        String admissionToken = admitUser(user);
        HoldInfo hold = holdSeat(user, seatId, admissionToken);

        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + user.token())
                        .content("{\"reservationId\":\"" + hold.reservationId() + "\",\"holdToken\":\"" + hold.holdToken() + "\",\"simulateDecline\":true}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.simulated").value(true))
                .andExpect(jsonPath("$.reservationStatus").value("PAYMENT_FAILED"));

        assertThat(jdbc.queryForObject("SELECT status FROM seats WHERE id = ?", String.class, seatId)).isEqualTo("AVAILABLE");
    }

    @Test
    void demoCheckoutScopesIdempotencyKeyPerReservationAndOwner() throws Exception {
        AuthResponse alice = register("alice-scope");
        AuthResponse bob = register("bob-scope");

        String aliceAdmission = admitUser(alice);
        String bobAdmission = admitUser(bob);

        HoldInfo aliceHold1 = holdSeat(alice, findSeat(3), aliceAdmission);
        HoldInfo aliceHold2 = holdSeat(alice, findSeat(4), aliceAdmission);
        HoldInfo bobHold = holdSeat(bob, findSeat(5), bobAdmission);

        String sharedClientKey = "shared-browser-retry-key";

        // Alice checks out hold 1 with sharedClientKey -> fresh 200
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + alice.token())
                        .header("Idempotency-Key", sharedClientKey)
                        .content("{\"reservationId\":\"" + aliceHold1.reservationId() + "\",\"holdToken\":\"" + aliceHold1.holdToken() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.replayed").value(false))
                .andExpect(jsonPath("$.reservationStatus").value("CONFIRMED"));

        // Alice retries hold 1 with the SAME sharedClientKey -> clean idempotent replay
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + alice.token())
                        .header("Idempotency-Key", sharedClientKey)
                        .content("{\"reservationId\":\"" + aliceHold1.reservationId() + "\",\"holdToken\":\"" + aliceHold1.holdToken() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.replayed").value(true))
                .andExpect(jsonPath("$.reservationStatus").value("CONFIRMED"));

        // Alice checks out hold 2 reusing the SAME client key -> no cross-reservation collision
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + alice.token())
                        .header("Idempotency-Key", sharedClientKey)
                        .content("{\"reservationId\":\"" + aliceHold2.reservationId() + "\",\"holdToken\":\"" + aliceHold2.holdToken() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.replayed").value(false))
                .andExpect(jsonPath("$.reservationStatus").value("CONFIRMED"));

        // Bob checks out his reservation reusing the EXACT SAME client key -> no cross-user collision
        mockMvc.perform(post("/api/demo/checkout")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + bob.token())
                        .header("Idempotency-Key", sharedClientKey)
                        .content("{\"reservationId\":\"" + bobHold.reservationId() + "\",\"holdToken\":\"" + bobHold.holdToken() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.replayed").value(false))
                .andExpect(jsonPath("$.reservationStatus").value("CONFIRMED"));

        // All stored keys are scoped under demo:<reservationId>:<sha256> and never equal the raw client key
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM idempotency_keys WHERE idempotency_key = ?",
                Integer.class, sharedClientKey)).isZero();
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM idempotency_keys WHERE idempotency_key LIKE 'demo:%'",
                Integer.class)).isEqualTo(3);

        outboxWorker.processBatch();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM tickets", Integer.class)).isEqualTo(3);
    }

    @Test
    void rotatingForgedForwardedHeaderDoesNotBypassPerAccountLoginRateLimitAndRequestIdIsSanitized() throws Exception {
        String email = "ratelimit-" + UUID.randomUUID().toString().substring(0, 8) + "@rush.local";
        authService.register(new RegisterRequest(email, "Limit User", "StrongPass#2026"));

        String body = "{\"email\":\"" + email + "\",\"password\":\"wrong-password\"}";
        int lastStatus = 0;
        for (int i = 0; i < 12; i++) {
            MvcResult res = mockMvc.perform(post("/api/auth/login")
                            .contentType(MediaType.APPLICATION_JSON)
                            .header("X-Forwarded-For", "198.51.100." + (i + 1))
                            .header("X-Request-Id", "bad id with spaces\t!")
                            .content(body))
                    .andReturn();
            lastStatus = res.getResponse().getStatus();
            String echoId = res.getResponse().getHeader("X-Request-Id");
            assertThat(echoId).isNotNull().doesNotContain(" ").matches("^[A-Za-z0-9._-]{1,64}$");
            if (lastStatus == 429) {
                break;
            }
        }
        assertThat(lastStatus).isEqualTo(429);
    }

    private AuthResponse register(String prefix) {
        String email = prefix + "-" + UUID.randomUUID().toString().substring(0, 6) + "@rush.local";
        return authService.register(new RegisterRequest(email, prefix, "StrongPass#2026"));
    }

    private String admitUser(AuthResponse user) throws Exception {
        // Seed an admin solely for queue promotion in test
        AuthResponse admin = register("promoter");
        jdbc.update("UPDATE users SET role = 'ADMIN' WHERE id = ?", admin.user().id());
        AuthResponse adminSession = authService.login(new AuthService.LoginRequest(admin.user().email(), "StrongPass#2026"));

        mockMvc.perform(post("/api/events/{eventId}/queue/join", ARENA_EVENT_ID)
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + user.token())
                        .content("{\"userId\":\"" + user.user().email() + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("WAITING"));

        mockMvc.perform(post("/api/events/{eventId}/queue/promote?count=10", ARENA_EVENT_ID)
                        .header("Authorization", "Bearer " + adminSession.token()))
                .andExpect(status().isOk());

        MvcResult statusRes = mockMvc.perform(
                        org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/api/events/{eventId}/queue/status", ARENA_EVENT_ID)
                                .param("userId", user.user().email())
                                .header("Authorization", "Bearer " + user.token()))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("ADMITTED"))
                .andReturn();

        JsonNode json = objectMapper.readTree(statusRes.getResponse().getContentAsString());
        return json.get("admissionToken").asString();
    }

    private HoldInfo holdSeat(AuthResponse user, UUID seatId, String admissionToken) throws Exception {
        MvcResult res = mockMvc.perform(post("/api/reservations/holds")
                        .contentType(MediaType.APPLICATION_JSON)
                        .header("Authorization", "Bearer " + user.token())
                        .header("X-Admission-Token", admissionToken)
                        .content("{\"eventId\":\"" + ARENA_EVENT_ID + "\",\"seatId\":\"" + seatId + "\",\"userId\":\"" + user.user().email() + "\",\"strategy\":\"POSTGRES_CONDITIONAL\"}"))
                .andExpect(status().isCreated())
                .andReturn();

        JsonNode json = objectMapper.readTree(res.getResponse().getContentAsString());
        return new HoldInfo(
                UUID.fromString(json.get("reservationId").asString()),
                UUID.fromString(json.get("holdToken").asString())
        );
    }

    private UUID findSeat(int offset) {
        return jdbc.queryForObject(
                "SELECT id FROM seats WHERE event_id = ? ORDER BY row_label, seat_number OFFSET ? LIMIT 1",
                UUID.class, ARENA_EVENT_ID, offset);
    }

    private record HoldInfo(UUID reservationId, UUID holdToken) {}
}
