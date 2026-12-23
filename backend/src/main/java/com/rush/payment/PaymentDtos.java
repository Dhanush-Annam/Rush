package com.rush.payment;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;

import java.time.Instant;
import java.util.UUID;

public final class PaymentDtos {

    private PaymentDtos() {}

    public record PaymentWebhookRequest(
            @NotNull UUID reservationId,
            @NotNull UUID holdToken,
            @NotBlank String userId,
            @NotBlank String providerPaymentId,
            boolean succeed,
            String failureReason,
            boolean crashAfterCommit
    ) {}

    public record PaymentWebhookResponse(
            UUID paymentId,
            UUID reservationId,
            String providerPaymentId,
            String paymentStatus,
            String reservationStatus,
            boolean replayed,
            Instant processedAt
    ) {}
}
