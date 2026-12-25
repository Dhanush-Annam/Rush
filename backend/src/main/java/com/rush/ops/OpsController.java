package com.rush.ops;

import com.rush.auth.AuthGuard;
import com.rush.auth.AuthTokenService.Claims;
import com.rush.ops.AuditLogRepository.AuditLogView;
import com.rush.ops.OpsService.IdempotencyLedgerView;
import com.rush.ops.OpsService.OutboxEventView;
import com.rush.ops.OpsService.PaymentLedgerView;
import com.rush.ops.OpsService.ReservationLedgerView;
import com.rush.ops.OpsService.SystemHealthSnapshot;
import com.rush.outbox.OutboxWorker;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.UUID;

@RestController
@RequestMapping("/api/ops")
public class OpsController {

    private final OpsService opsService;
    private final OutboxWorker outboxWorker;
    private final AuditLogRepository auditLogRepository;
    private final AuthGuard authGuard;

    public OpsController(OpsService opsService,
                         OutboxWorker outboxWorker,
                         AuditLogRepository auditLogRepository,
                         AuthGuard authGuard) {
        this.opsService = opsService;
        this.outboxWorker = outboxWorker;
        this.auditLogRepository = auditLogRepository;
        this.authGuard = authGuard;
    }

    @GetMapping("/outbox")
    public List<OutboxEventView> listOutbox(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam(defaultValue = "ALL") String status,
            @RequestParam(defaultValue = "60") int limit
    ) {
        authGuard.requireAdmin(authHeader);
        return opsService.listOutbox(status, limit);
    }

    @PostMapping("/outbox/{id}/replay")
    public Map<String, Object> replay(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @PathVariable long id
    ) {
        Claims admin = authGuard.requireAdmin(authHeader);
        opsService.replayOutboxEvent(id);
        int drained = outboxWorker.processBatch();
        auditLogRepository.record(admin.sub(), admin.email(), "OUTBOX_REPLAY", "OUTBOX", String.valueOf(id), Map.of("drained", drained));
        return Map.of("replayedId", id, "drained", drained);
    }

    @PostMapping("/outbox/drain")
    public Map<String, Object> drain(
            @RequestHeader(value = "Authorization", required = false) String authHeader
    ) {
        Claims admin = authGuard.requireAdmin(authHeader);
        int drained = outboxWorker.processBatch();
        auditLogRepository.record(admin.sub(), admin.email(), "OUTBOX_DRAIN", "OUTBOX", null, Map.of("drained", drained));
        return Map.of("drained", drained);
    }

    @GetMapping("/payments")
    public List<PaymentLedgerView> listPayments(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam(required = false) UUID eventId,
            @RequestParam(defaultValue = "60") int limit
    ) {
        authGuard.requireAdmin(authHeader);
        return opsService.listPayments(eventId, limit);
    }

    @GetMapping("/idempotency")
    public List<IdempotencyLedgerView> listIdempotency(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam(defaultValue = "60") int limit
    ) {
        authGuard.requireAdmin(authHeader);
        return opsService.listIdempotencyKeys(limit);
    }

    @GetMapping("/reservations")
    public List<ReservationLedgerView> listReservations(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam(defaultValue = "ALL") String status,
            @RequestParam(defaultValue = "120") int limit
    ) {
        authGuard.requireAdmin(authHeader);
        return opsService.listReservations(status, limit);
    }

    @GetMapping("/audit")
    public List<AuditLogView> listAuditLogs(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestParam(defaultValue = "80") int limit
    ) {
        authGuard.requireAdmin(authHeader);
        return auditLogRepository.findRecent(limit);
    }

    @GetMapping("/system")
    public SystemHealthSnapshot system(
            @RequestHeader(value = "Authorization", required = false) String authHeader
    ) {
        authGuard.requireAdmin(authHeader);
        return opsService.systemHealth();
    }
}
