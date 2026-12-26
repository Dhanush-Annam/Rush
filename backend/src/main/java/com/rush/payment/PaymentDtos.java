package com.rush.payment;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

import java.time.Instant;
import java.util.UUID;

public final class PaymentDtos {

    private PaymentDtos() {}

    public record PaymentWebhookRequest(
            @NotNull UUID reservationId,
            @NotNull UUID holdToken,
            @NotBlank @Size(max = 100) String userId,
            @NotBlank @Size(max = 120) String providerPaymentId,
            boolean succeed,
            @Size(max = 200) String failureReason,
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
