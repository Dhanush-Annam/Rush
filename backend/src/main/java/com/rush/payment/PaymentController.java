package com.rush.payment;

import com.rush.common.ApiException;
import com.rush.payment.PaymentDtos.PaymentWebhookRequest;
import com.rush.payment.PaymentDtos.PaymentWebhookResponse;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.Validator;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.ObjectMapper;

import java.util.Set;
import java.util.stream.Collectors;

@RestController
@RequestMapping("/api/payments")
public class PaymentController {

    private final PaymentService paymentService;
    private final PaymentWebhookSignatureService signatureService;
    private final ObjectMapper objectMapper;
    private final Validator validator;

    public PaymentController(PaymentService paymentService,
                             PaymentWebhookSignatureService signatureService,
                             ObjectMapper objectMapper,
                             Validator validator) {
        this.paymentService = paymentService;
        this.signatureService = signatureService;
        this.objectMapper = objectMapper;
        this.validator = validator;
    }

    @PostMapping("/webhook")
    public PaymentWebhookResponse webhook(
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestHeader(value = "X-Rush-Signature", required = false) String signature,
            @RequestBody String rawBody
    ) {
        signatureService.verifyIfRequired(signature, rawBody);

        PaymentWebhookRequest request;
        try {
            request = objectMapper.readValue(rawBody, PaymentWebhookRequest.class);
        } catch (Exception ex) {
            throw ApiException.badRequest("MALFORMED_REQUEST", "Request body is invalid JSON");
        }

        Set<ConstraintViolation<PaymentWebhookRequest>> violations = validator.validate(request);
        if (!violations.isEmpty()) {
            String message = violations.stream()
                    .map(v -> v.getPropertyPath() + ": " + v.getMessage())
                    .collect(Collectors.joining("; "));
            throw ApiException.badRequest("VALIDATION_ERROR", message);
        }

        return paymentService.processWebhook(idempotencyKey, request);
    }
}
