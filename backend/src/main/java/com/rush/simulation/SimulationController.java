package com.rush.simulation;

import com.rush.simulation.SimulationDtos.RunSimulationRequest;
import com.rush.simulation.SimulationDtos.SimulationResult;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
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

    public SimulationController(SimulationService simulationService) {
        this.simulationService = simulationService;
    }

    @PostMapping("/run")
    public SimulationResult run(@Valid @RequestBody RunSimulationRequest request) {
        return simulationService.run(request);
    }

    @GetMapping("/history")
    public List<SimulationResult> history(@RequestParam(defaultValue = "30") int limit) {
        return simulationService.listHistory(limit);
    }

    @PostMapping("/events/{eventId}/reset")
    public Map<String, String> resetEvent(@PathVariable UUID eventId) {
        simulationService.resetEvent(eventId);
        return Map.of("status", "reset", "eventId", eventId.toString());
    }
}
