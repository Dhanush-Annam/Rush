package com.rush.simulation;

import com.rush.reservation.HoldStrategy;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

public final class SimulationDtos {

    private SimulationDtos() {}

    public enum ScenarioType {
        STAMPEDE_ALL_SEATS,
        HOT_SEAT_CONTENTION,
        PAYMENT_FAILURES,
        DUPLICATE_WEBHOOKS,
        CRASH_AFTER_COMMIT
    }

    public record RunSimulationRequest(
            @NotNull UUID eventId,
            @NotNull ScenarioType scenario,
            HoldStrategy strategy,
            @Min(1) @Max(1000) Integer virtualUsers,
            @Min(0) @Max(100) Integer paymentFailurePercent,
            @Min(1) @Max(10) Integer duplicateWebhookFactor,
            Boolean resetBeforeRun
    ) {}

    public record SimulationResult(
            UUID runId,
            UUID eventId,
            ScenarioType scenario,
            HoldStrategy strategy,
            int virtualUsers,
            int totalRequests,
            int successfulHolds,
            int rejectedHolds,
            int confirmedBookings,
            int failedPayments,
            int refundRequiredPayments,
            int duplicateReplays,
            int simulatedCrashesRecovered,
            int ticketsIssued,
            int oversoldSeats,
            double durationMs,
            double requestsPerSecond,
            double p50LatencyMs,
            double p95LatencyMs,
            double p99LatencyMs,
            List<String> notes,
            Instant completedAt
    ) {}
}
