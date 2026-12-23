package com.rush.ops;

import com.rush.ops.OpsService.IdempotencyLedgerView;
import com.rush.ops.OpsService.OutboxEventView;
import com.rush.ops.OpsService.PaymentLedgerView;
import com.rush.ops.OpsService.ReservationLedgerView;
import com.rush.ops.OpsService.SystemHealthSnapshot;
import com.rush.outbox.OutboxWorker;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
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

    public OpsController(OpsService opsService, OutboxWorker outboxWorker) {
        this.opsService = opsService;
        this.outboxWorker = outboxWorker;
    }

    @GetMapping("/outbox")
    public List<OutboxEventView> listOutbox(
            @RequestParam(defaultValue = "ALL") String status,
            @RequestParam(defaultValue = "60") int limit
    ) {
        return opsService.listOutbox(status, limit);
    }

    @PostMapping("/outbox/{id}/replay")
    public Map<String, Object> replay(@PathVariable long id) {
        opsService.replayOutboxEvent(id);
        int drained = outboxWorker.processBatch();
        return Map.of("replayedId", id, "drained", drained);
    }

    @PostMapping("/outbox/drain")
    public Map<String, Object> drain() {
        int drained = outboxWorker.processBatch();
        return Map.of("drained", drained);
    }

    @GetMapping("/payments")
    public List<PaymentLedgerView> listPayments(
            @RequestParam(required = false) UUID eventId,
            @RequestParam(defaultValue = "60") int limit
    ) {
        return opsService.listPayments(eventId, limit);
    }

    @GetMapping("/idempotency")
    public List<IdempotencyLedgerView> listIdempotency(@RequestParam(defaultValue = "60") int limit) {
        return opsService.listIdempotencyKeys(limit);
    }

    @GetMapping("/reservations")
    public List<ReservationLedgerView> listReservations(
            @RequestParam(defaultValue = "ALL") String status,
            @RequestParam(defaultValue = "120") int limit
    ) {
        return opsService.listReservations(status, limit);
    }

    @GetMapping("/system")
    public SystemHealthSnapshot system() {
        return opsService.systemHealth();
    }
}
