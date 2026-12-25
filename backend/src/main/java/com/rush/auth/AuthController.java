package com.rush.auth;

import com.rush.auth.AuthService.AuthResponse;
import com.rush.auth.AuthService.LoginRequest;
import com.rush.auth.AuthService.RegisterRequest;
import com.rush.auth.AuthService.UserView;
import com.rush.common.ApiException;
import com.rush.queue.RateLimiterService;
import com.rush.queue.RateLimiterService.RateLimitResult;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.util.Locale;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final AuthService authService;
    private final RateLimiterService rateLimiter;

    public AuthController(AuthService authService, RateLimiterService rateLimiter) {
        this.authService = authService;
        this.rateLimiter = rateLimiter;
    }

    @PostMapping("/register")
    @ResponseStatus(HttpStatus.CREATED)
    public AuthResponse register(@Valid @RequestBody RegisterRequest request, HttpServletRequest httpReq) {
        checkAuthRateLimit("register:" + clientIp(httpReq), 10, 60);
        return authService.register(request);
    }

    @PostMapping("/login")
    public AuthResponse login(@Valid @RequestBody LoginRequest request, HttpServletRequest httpReq) {
        String key = "login:" + clientIp(httpReq) + ":" + request.email().trim().toLowerCase(Locale.ROOT);
        checkAuthRateLimit(key, 15, 60);
        return authService.login(request);
    }

    @GetMapping("/me")
    public UserView me(@RequestHeader(value = "Authorization", required = false) String authHeader) {
        return authService.me(authHeader);
    }

    private void checkAuthRateLimit(String key, int maxRequests, int windowSeconds) {
        RateLimitResult rl = rateLimiter.check(key, maxRequests, windowSeconds);
        if (!rl.allowed()) {
            throw ApiException.tooManyRequests(
                    "RATE_LIMIT_EXCEEDED",
                    "Too many authentication attempts; retry after " + Math.max(1, rl.retryAfterMs() / 1000L) + "s"
            );
        }
    }

    private String clientIp(HttpServletRequest req) {
        String forwarded = req.getHeader("X-Forwarded-For");
        if (forwarded != null && !forwarded.isBlank()) {
            return forwarded.split(",")[0].trim();
        }
        return req.getRemoteAddr() == null ? "unknown" : req.getRemoteAddr();
    }
}
