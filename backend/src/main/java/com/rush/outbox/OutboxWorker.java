package com.rush.outbox;

import com.rush.config.RushProperties;
import com.rush.outbox.OutboxRepository.OutboxRecord;
import com.rush.ticket.TicketRepository;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionTemplate;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.util.List;
import java.util.UUID;

/**
 * Polls PostgreSQL transactional outbox using FOR UPDATE SKIP LOCKED.
 *
 * <p>Guarantees at-least-once delivery with idempotent side effects:
 * if this worker crashes after issuing a ticket but before marking PUBLISHED,
 * the retry hits ON CONFLICT (reservation_id) DO NOTHING.
 */
@Component
public class OutboxWorker {

    private static final Logger log = LoggerFactory.getLogger(OutboxWorker.class);

    private final OutboxRepository outboxRepository;
    private final TicketRepository ticketRepository;
    private final NamedParameterJdbcTemplate jdbc;
    private final TransactionTemplate txTemplate;
    private final ObjectMapper objectMapper;
    private final RushProperties properties;
    private final Counter publishedCounter;
    private final Counter failedCounter;
    private final Counter refundedCounter;

    public OutboxWorker(OutboxRepository outboxRepository,
                        TicketRepository ticketRepository,
                        NamedParameterJdbcTemplate jdbc,
                        TransactionTemplate txTemplate,
                        ObjectMapper objectMapper,
                        RushProperties properties,
                        MeterRegistry meterRegistry) {
        this.outboxRepository = outboxRepository;
        this.ticketRepository = ticketRepository;
        this.jdbc = jdbc;
        this.txTemplate = txTemplate;
        this.objectMapper = objectMapper;
        this.properties = properties;
        this.publishedCounter = Counter.builder("rush.outbox.published").register(meterRegistry);
        this.failedCounter = Counter.builder("rush.outbox.failed").register(meterRegistry);
        this.refundedCounter = Counter.builder("rush.payments.refunded").register(meterRegistry);
    }

    @Scheduled(fixedDelayString = "${rush.outbox.fixed-delay-ms:500}")
    public void pollScheduled() {
        if (!properties.outbox().enabled()) {
            return;
        }
        processBatch();
    }

    /**
     * Callable directly by integration tests and chaos scenarios to deterministically drain outbox.
     * Uses lease-claim -> independent dispatch tx -> ack/retry tx so row locks are never held
     * across dispatch work and a single poison-pill event never aborts the batch on any tx manager.
     */
    public int processBatch() {
        int maxPerRun = Math.max(1, properties.outbox().batchSize());
        int processed = 0;
        for (int i = 0; i < maxPerRun; i++) {
            OutboxRecord record = txTemplate.execute(status ->
                    outboxRepository.claimNextWithLease(30).orElse(null));
            if (record == null) {
                break;
            }
            try {
                txTemplate.executeWithoutResult(status -> dispatch(record));
                txTemplate.executeWithoutResult(status -> outboxRepository.markPublished(record.id()));
                publishedCounter.increment();
                processed++;
            } catch (Exception ex) {
                log.warn("Outbox dispatch failed for id={} type={} attempt={}: {}",
                        record.id(), record.eventType(), record.attempts() + 1, ex.getMessage());
                txTemplate.executeWithoutResult(status ->
                        outboxRepository.markRetryOrFailed(record.id(), record.attempts(), record.maxAttempts(), ex.getMessage()));
                failedCounter.increment();
            }
        }
        return processed;
    }

    private void dispatch(OutboxRecord record) {
        JsonNode payload = objectMapper.readTree(record.payloadJson());
        switch (record.eventType()) {
            case "RESERVATION_CONFIRMED" -> {
                UUID reservationId = UUID.fromString(payload.get("reservationId").asString());
                UUID eventId = UUID.fromString(payload.get("eventId").asString());
                UUID seatId = UUID.fromString(payload.get("seatId").asString());
                String userId = payload.get("userId").asString();
                String seatCode = payload.get("seatCode").asString();
                ticketRepository.issueTicketIdempotently(reservationId, eventId, seatId, userId, seatCode);
            }
            case "PAYMENT_REFUND_REQUESTED" -> {
                UUID paymentId = UUID.fromString(payload.get("paymentId").asString());
                // Idempotent compensating saga step: REFUND_REQUIRED -> REFUNDED.
                int updated = jdbc.update("""
                        UPDATE payments
                        SET status = 'REFUNDED',
                            updated_at = now()
                        WHERE id = :paymentId
                          AND status = 'REFUND_REQUIRED'
                        """, new MapSqlParameterSource("paymentId", paymentId));
                if (updated > 0) {
                    refundedCounter.increment();
                }
                log.info("Compensating refund settled for payment={} updated={}", paymentId, updated);
            }
            case "PAYMENT_FAILED" ->
                    log.debug("Payment failure notification recorded for reservation={}",
                            payload.path("reservationId").asString(""));
            default -> log.warn("Ignoring unknown outbox eventType={} id={}", record.eventType(), record.id());
        }
    }
}
