package com.rush.queue;

import com.rush.auth.AuthGuard;
import com.rush.common.ApiException;
import com.rush.queue.RateLimiterService.RateLimitResult;
import com.rush.queue.WaitingRoomService.PromotionResult;
import com.rush.queue.WaitingRoomService.QueueStatsResponse;
import com.rush.queue.WaitingRoomService.QueueStatusResponse;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.UUID;

@RestController
@RequestMapping("/api/events/{eventId}/queue")
public class WaitingRoomController {

    private final WaitingRoomService waitingRoomService;
    private final AuthGuard authGuard;
    private final RateLimiterService rateLimiterService;

    public WaitingRoomController(WaitingRoomService waitingRoomService,
                                 AuthGuard authGuard,
                                 RateLimiterService rateLimiterService) {
        this.waitingRoomService = waitingRoomService;
        this.authGuard = authGuard;
        this.rateLimiterService = rateLimiterService;
    }

    public record JoinQueueRequest(@NotBlank @Size(max = 100) String userId) {}

    @PostMapping("/join")
    public QueueStatusResponse join(
            @PathVariable UUID eventId,
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @Valid @RequestBody JoinQueueRequest request
    ) {
        authGuard.verifyOwnershipIfRequired(authHeader, request.userId());
        RateLimitResult rl = rateLimiterService.check("queue-join:" + eventId + ":" + request.userId(), 20, 10);
        if (!rl.allowed()) {
            throw ApiException.tooManyRequests(
                    "RATE_LIMIT_EXCEEDED",
                    "Too many queue requests; retry after " + Math.max(1, rl.retryAfterMs() / 1000L) + "s"
            );
        }
        return waitingRoomService.join(eventId, request.userId());
    }

    @GetMapping("/status")
    public QueueStatusResponse status(
            @PathVariable UUID eventId,
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam String userId
    ) {
        String normalizedUserId = userId == null ? "" : userId.trim();
        if (normalizedUserId.isEmpty() || normalizedUserId.length() > 100) {
            throw ApiException.badRequest("INVALID_PARAMETER", "userId must be between 1 and 100 characters");
        }
        authGuard.verifyOwnershipIfRequired(authHeader, normalizedUserId);
        return waitingRoomService.status(eventId, normalizedUserId);
    }

    @GetMapping("/stats")
    public QueueStatsResponse stats(@PathVariable UUID eventId) {
        return waitingRoomService.stats(eventId);
    }

    @PostMapping("/promote")
    public PromotionResult promote(
            @PathVariable UUID eventId,
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam(defaultValue = "20") int count
    ) {
        authGuard.requireAdmin(authHeader);
        return waitingRoomService.promoteBatch(eventId, Math.min(Math.max(count, 1), 1000));
    }
}
