package com.rush;

import com.rush.reservation.HoldStrategy;
import com.rush.simulation.SimulationDtos.RunSimulationRequest;
import com.rush.simulation.SimulationDtos.ScenarioType;
import com.rush.simulation.SimulationDtos.SimulationResult;
import com.rush.simulation.SimulationService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.test.context.TestPropertySource;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = {
        "rush.queue.auto-promote-enabled=false",
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class SimulationIntegrationTest {

    private static final UUID ARENA_EVENT_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");

    @Autowired
    private SimulationService simulationService;

    @Test
    void hotSeatContentionAndDuplicateWebhooksAndCrashRecoveryProduceZeroOversells() {
        SimulationResult hot = simulationService.run(new RunSimulationRequest(
                ARENA_EVENT_ID, ScenarioType.HOT_SEAT_CONTENTION, HoldStrategy.POSTGRES_CONDITIONAL, 100, null, null, true));
        assertThat(hot.successfulHolds()).isEqualTo(1);
        assertThat(hot.rejectedHolds()).isEqualTo(99);
        assertThat(hot.confirmedBookings()).isEqualTo(1);
        assertThat(hot.ticketsIssued()).isEqualTo(1);
        assertThat(hot.oversoldSeats()).isZero();

        SimulationResult dups = simulationService.run(new RunSimulationRequest(
                ARENA_EVENT_ID, ScenarioType.DUPLICATE_WEBHOOKS, HoldStrategy.REDIS_GATE_POSTGRES, 20, 0, 5, true));
        assertThat(dups.confirmedBookings()).isEqualTo(20);
        assertThat(dups.duplicateReplays()).isEqualTo(80);
        assertThat(dups.ticketsIssued()).isEqualTo(20);
        assertThat(dups.oversoldSeats()).isZero();

        SimulationResult crash = simulationService.run(new RunSimulationRequest(
                ARENA_EVENT_ID, ScenarioType.CRASH_AFTER_COMMIT, HoldStrategy.POSTGRES_CONDITIONAL, 15, 0, 1, true));
        assertThat(crash.simulatedCrashesRecovered()).isEqualTo(15);
        assertThat(crash.duplicateReplays()).isEqualTo(15);
        assertThat(crash.ticketsIssued()).isEqualTo(15);
        assertThat(crash.oversoldSeats()).isZero();
    }
}
