package com.rush;

import com.rush.auth.AuthService;
import com.rush.auth.AuthService.AuthResponse;
import com.rush.auth.AuthService.LoginRequest;
import com.rush.auth.AuthService.RegisterRequest;
import com.rush.common.ApiException;
import com.rush.event.EventController;
import com.rush.event.EventDtos.CreateEventRequest;
import com.rush.event.EventDtos.EventSummary;
import com.rush.ops.OpsService;
import com.rush.ops.OpsService.SystemHealthSnapshot;
import com.rush.ops.PlatformStatsService;
import com.rush.ops.PlatformStatsService.PlatformOverview;
import com.rush.reservation.HoldStrategy;
import com.rush.simulation.SimulationDtos.RunSimulationRequest;
import com.rush.simulation.SimulationDtos.ScenarioType;
import com.rush.simulation.SimulationDtos.SimulationResult;
import com.rush.simulation.SimulationService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;

import java.util.List;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@SpringBootTest
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = {
        "rush.queue.auto-promote-enabled=false",
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class ProductionFeaturesIntegrationTest {

    @Autowired
    private AuthService authService;

    @Autowired
    private EventController eventController;

    @Autowired
    private OpsService opsService;

    @Autowired
    private PlatformStatsService platformStatsService;

    @Autowired
    private SimulationService simulationService;

    @Autowired
    private JdbcTemplate jdbc;

    @Test
    void authRegisterLoginAndRbacEventCreationWorkEndToEnd() {
        String email = "tester-" + UUID.randomUUID().toString().substring(0, 8) + "@rush.local";
        AuthResponse registered = authService.register(new RegisterRequest(email, "Test User", "strongpass123"));
        UUID createdEventId = null;
        try {
            assertThat(registered.user().role()).isEqualTo("USER");
            assertThat(registered.token()).isNotBlank();

            // Wrong password rejected
            assertThatThrownBy(() -> authService.login(new LoginRequest(email, "wrongpass")))
                    .isInstanceOf(ApiException.class)
                    .extracting("code").isEqualTo("INVALID_CREDENTIALS");

            // Regular USER cannot create events (403)
            CreateEventRequest req = new CreateEventRequest(
                    "Integration Test Night", "Test Hall", "CONCERT", "Test event", "QA Org",
                    4, 5, 2, 200000, 120000, 80000, "LIVE");
            assertThatThrownBy(() -> eventController.createEvent("Bearer " + registered.token(), req))
                    .isInstanceOf(ApiException.class)
                    .extracting("code").isEqualTo("ADMIN_REQUIRED");

            // Seeded ADMIN organizer CAN create events
            AuthResponse admin = authService.login(new LoginRequest("organizer@rush.local", "organizer123"));
            EventSummary created = eventController.createEvent("Bearer " + admin.token(), req);
            createdEventId = created.id();
            assertThat(created.totalSeats()).isEqualTo(20);
            assertThat(created.availableSeats()).isEqualTo(20);
            assertThat(created.minPriceCents()).isEqualTo(80000);
            assertThat(created.maxPriceCents()).isEqualTo(200000);
        } finally {
            if (createdEventId != null) {
                jdbc.update("DELETE FROM events WHERE id = ?", createdEventId);
                jdbc.update(
                        "DELETE FROM audit_logs WHERE target_type = 'EVENT' AND target_id = ?",
                        createdEventId.toString());
            }
            jdbc.update("DELETE FROM users WHERE id = ?", registered.user().id());
        }
    }

    @Test
    void simulationHistoryPersistsAndOpsHealthReportsLiveTelemetry() {
        UUID eventId = UUID.fromString("11111111-1111-1111-1111-111111111111");
        SimulationResult run = simulationService.run(new RunSimulationRequest(
                eventId, ScenarioType.HOT_SEAT_CONTENTION, HoldStrategy.POSTGRES_CONDITIONAL, 25, 0, 1, true));

        List<SimulationResult> history = simulationService.listHistory(10);
        assertThat(history).anyMatch(h -> h.runId().equals(run.runId()));

        SystemHealthSnapshot health = opsService.systemHealth();
        assertThat(health.redisUp()).isTrue();
        assertThat(health.postgresVersion()).startsWith("17");
        assertThat(health.hikariMax()).isPositive();
        assertThat(health.virtualThreadsEnabled()).isTrue();

        PlatformOverview overview = platformStatsService.overview();
        assertThat(overview.totalEvents()).isGreaterThanOrEqualTo(6);
        assertThat(overview.oversoldSeats()).isZero();
        assertThat(overview.simulationRuns()).isGreaterThanOrEqualTo(1);
        assertThat(overview.peakRps()).isNotNull().isPositive();
        assertThat(overview.holdTtlSeconds()).isPositive();
        assertThat(overview.demoUsersSeeded()).isTrue();
        assertThat(overview.chaosEnabled()).isTrue();
    }
}
