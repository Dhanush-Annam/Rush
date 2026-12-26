package com.rush.payment;

import com.rush.auth.AuthGuard;
import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import com.rush.payment.PaymentDtos.PaymentWebhookRequest;
import com.rush.payment.PaymentDtos.PaymentWebhookResponse;
import com.rush.queue.RateLimiterService;
import com.rush.queue.RateLimiterService.RateLimitResult;
import com.rush.reservation.ReservationDtos.ReservationView;
import com.rush.reservation.ReservationService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.UUID;

/**
 * Authenticated, rate-limited, ownership-checked simulated checkout endpoint for browser demos.
 *
 * <p>Keeps the server-to-server {@code POST /api/payments/webhook} strictly HMAC-signed in
 * production. Never accepts client-supplied user IDs, amounts, provider payment IDs, or
 * fault-injection flags — all payment metadata is derived server-side from the reservation.
 * No real money is charged.
 */
@RestController
@RequestMapping("/api/demo")
public class DemoCheckoutController {

    private static final int MAX_IDEMPOTENCY_KEY_LEN = 160;

    private final ReservationService reservationService;
    private final PaymentService paymentService;
    private final AuthGuard authGuard;
    private final RateLimiterService rateLimiterService;
    private final RushProperties properties;

    public DemoCheckoutController(ReservationService reservationService,
                                  PaymentService paymentService,
                                  AuthGuard authGuard,
                                  RateLimiterService rateLimiterService,
                                  RushProperties properties) {
        this.reservationService = reservationService;
        this.paymentService = paymentService;
        this.authGuard = authGuard;
        this.rateLimiterService = rateLimiterService;
        this.properties = properties;
    }

    public record DemoCheckoutRequest(
            @NotNull UUID reservationId,
            @NotNull UUID holdToken,
            Boolean simulateDecline
    ) {}

    public record DemoCheckoutResponse(
            UUID paymentId,
            UUID reservationId,
            String providerPaymentId,
            String paymentStatus,
            String reservationStatus,
            boolean replayed,
            boolean simulated,
            Instant processedAt
    ) {}

    @PostMapping("/checkout")
    public DemoCheckoutResponse checkout(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @Valid @RequestBody DemoCheckoutRequest request
    ) {
        if (!properties.demoCheckout().enabled()) {
            throw ApiException.forbidden("DEMO_CHECKOUT_DISABLED", "Simulated browser checkout is disabled in this environment");
        }

        // Authenticate BEFORE loading reservation details so unauthenticated callers cannot probe IDs.
        String credential = authGuard.resolveCredential(authHeader);
        if (authGuard.isStrictAuthEnforced() || (credential != null && !credential.isBlank())) {
            authGuard.requireAuthenticated(authHeader);
        }

        ReservationView reservation = reservationService.findReservationById(request.reservationId())
                .orElseThrow(() -> ApiException.notFound("RESERVATION_NOT_FOUND", "Reservation not found: " + request.reservationId()));

        // Enforce strict self-ownership (even ADMIN cannot simulate-pay another user's hold).
        authGuard.verifySelfOwnershipIfRequired(authHeader, reservation.userId());

        RateLimitResult rl = rateLimiterService.checkStrict(
                "demo-checkout:" + reservation.eventId() + ":" + reservation.userId(),
                20,
                60
        );
        if (!rl.allowed()) {
            throw ApiException.tooManyRequests(
                    "RATE_LIMIT_EXCEEDED",
                    "Too many checkout attempts; retry after " + Math.max(1, rl.retryAfterMs() / 1000L) + "s"
            );
        }

        boolean decline = Boolean.TRUE.equals(request.simulateDecline());
        String derivedProviderPaymentId = "demo-pay-" + reservation.reservationId();
        String clientKey = (idempotencyKey != null && !idempotencyKey.isBlank())
                ? idempotencyKey.trim()
                : "default";
        if (clientKey.length() > MAX_IDEMPOTENCY_KEY_LEN) {
            throw ApiException.badRequest(
                    "VALIDATION_ERROR",
                    "Idempotency-Key must be at most " + MAX_IDEMPOTENCY_KEY_LEN + " characters"
            );
        }
        String derivedIdempotencyKey = scopedDemoIdempotencyKey(
                reservation.reservationId(),
                reservation.userId(),
                clientKey
        );

        PaymentWebhookResponse res = paymentService.processWebhook(
                derivedIdempotencyKey,
                new PaymentWebhookRequest(
                        reservation.reservationId(),
                        request.holdToken(),
                        reservation.userId(),
                        derivedProviderPaymentId,
                        !decline,
                        decline ? "SIMULATED_DEMO_DECLINE" : null,
                        false
                )
        );

        return new DemoCheckoutResponse(
                res.paymentId(),
                res.reservationId(),
                res.providerPaymentId(),
                res.paymentStatus(),
                res.reservationStatus(),
                res.replayed(),
                true,
                res.processedAt()
        );
    }

    /**
     * Scopes browser checkout idempotency keys to (reservationId, userId, clientKey) under a
     * dedicated {@code demo:} namespace so arbitrary client keys can never collide across
     * reservations, users, or server-to-server webhook keys. Always 106 chars (fits VARCHAR(160)).
     */
    private static String scopedDemoIdempotencyKey(UUID reservationId, String userId, String clientKey) {
        String material = reservationId + "\0" + userId + "\0" + clientKey;
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            String hash = HexFormat.of().formatHex(md.digest(material.getBytes(StandardCharsets.UTF_8)));
            return "demo:" + reservationId + ":" + hash;
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 not available", e);
        }
    }
}
