package com.rush.queue;

import com.rush.queue.WaitingRoomService.PromotionResult;
import com.rush.queue.WaitingRoomService.QueueStatsResponse;
import com.rush.queue.WaitingRoomService.QueueStatusResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
@RequestMapping("/api/events/{eventId}/queue")
public class WaitingRoomController {

    private final WaitingRoomService waitingRoomService;

    public WaitingRoomController(WaitingRoomService waitingRoomService) {
        this.waitingRoomService = waitingRoomService;
    }

    public record JoinQueueRequest(@NotBlank String userId) {}

    @PostMapping("/join")
    public QueueStatusResponse join(@PathVariable UUID eventId, @Valid @RequestBody JoinQueueRequest request) {
        return waitingRoomService.join(eventId, request.userId());
    }

    @GetMapping("/status")
    public QueueStatusResponse status(@PathVariable UUID eventId, @RequestParam String userId) {
        return waitingRoomService.status(eventId, userId);
    }

    @GetMapping("/stats")
    public QueueStatsResponse stats(@PathVariable UUID eventId) {
        return waitingRoomService.stats(eventId);
    }

    @PostMapping("/promote")
    public PromotionResult promote(@PathVariable UUID eventId,
                                   @RequestParam(defaultValue = "20") int count) {
        return waitingRoomService.promoteBatch(eventId, Math.min(Math.max(count, 1), 1000));
    }
}
