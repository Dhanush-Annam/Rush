package com.rush.simulation;

import com.rush.auth.AuthGuard;
import com.rush.auth.AuthTokenService.Claims;
import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.ops.AuditLogRepository;
import com.rush.simulation.SimulationDtos.RunSimulationRequest;
import com.rush.simulation.SimulationDtos.SimulationResult;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/simulations")
public class SimulationController {

    private final SimulationService simulationService;
    private final AuditLogRepository auditLogRepository;
    private final AuthGuard authGuard;
    private final RushProperties properties;

    public SimulationController(SimulationService simulationService,
                                AuditLogRepository auditLogRepository,
                                AuthGuard authGuard,
                                RushProperties properties) {
        this.simulationService = simulationService;
        this.auditLogRepository = auditLogRepository;
        this.authGuard = authGuard;
        this.properties = properties;
    }

    @PostMapping("/run")
    public SimulationResult run(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @Valid @RequestBody RunSimulationRequest request
    ) {
        ensureChaosEnabled();
        Claims admin = authGuard.requireAdmin(authHeader);
        SimulationResult result = simulationService.run(request);
        auditLogRepository.record(
                admin.sub(),
                admin.email(),
                "SIMULATION_RUN",
                "EVENT",
                request.eventId().toString(),
                Map.of(
                        "scenario", request.scenario().name(),
                        "strategy", result.strategy().name(),
                        "virtualUsers", result.virtualUsers(),
                        "oversoldSeats", result.oversoldSeats()
                )
        );
        return result;
    }

    @GetMapping("/history")
    public List<SimulationResult> history(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam(defaultValue = "30") int limit
    ) {
        authGuard.requireAdmin(authHeader);
        return simulationService.listHistory(limit);
    }

    @PostMapping("/events/{eventId}/reset")
    public Map<String, String> resetEvent(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @PathVariable UUID eventId
    ) {
        ensureChaosEnabled();
        Claims admin = authGuard.requireAdmin(authHeader);
        simulationService.resetEvent(eventId);
        auditLogRepository.record(admin.sub(), admin.email(), "EVENT_RESET", "EVENT", eventId.toString(), Map.of());
        return Map.of("status", "reset", "eventId", eventId.toString());
    }

    private void ensureChaosEnabled() {
        if (!properties.chaos().enabled()) {
            throw ApiException.forbidden("CHAOS_DISABLED", "Chaos simulations and event resets are disabled in this environment");
        }
    }
}
