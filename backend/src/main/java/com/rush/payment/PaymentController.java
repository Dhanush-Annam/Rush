package com.rush.payment;

import com.rush.payment.PaymentDtos.PaymentWebhookRequest;
import com.rush.payment.PaymentDtos.PaymentWebhookResponse;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/payments")
public class PaymentController {

    private final PaymentService paymentService;

    public PaymentController(PaymentService paymentService) {
        this.paymentService = paymentService;
    }

    @PostMapping("/webhook")
    public PaymentWebhookResponse webhook(
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody PaymentWebhookRequest request
    ) {
        return paymentService.processWebhook(idempotencyKey, request);
    }
}
