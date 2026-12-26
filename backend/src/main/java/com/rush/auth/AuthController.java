package com.rush.auth;

import com.rush.auth.AuthService.AuthResponse;
import com.rush.auth.AuthService.LoginRequest;
import com.rush.auth.AuthService.RegisterRequest;
import com.rush.auth.AuthService.UserView;
import com.rush.common.ApiException;
import com.rush.common.ClientIpResolver;
import com.rush.queue.RateLimiterService;
import com.rush.queue.RateLimiterService.RateLimitResult;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;
import java.util.Locale;
import java.util.Map;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final AuthService authService;
    private final RateLimiterService rateLimiter;
    private final ClientIpResolver clientIpResolver;
    private final SessionCookieService sessionCookieService;

    public AuthController(AuthService authService,
                          RateLimiterService rateLimiter,
                          ClientIpResolver clientIpResolver,
                          SessionCookieService sessionCookieService) {
        this.authService = authService;
        this.rateLimiter = rateLimiter;
        this.clientIpResolver = clientIpResolver;
        this.sessionCookieService = sessionCookieService;
    }

    @PostMapping("/register")
    @ResponseStatus(HttpStatus.CREATED)
    public AuthResponse register(@Valid @RequestBody RegisterRequest request,
                                 HttpServletRequest httpReq,
                                 HttpServletResponse httpRes) {
        String ip = clientIpResolver.resolve(httpReq);
        checkAuthRateLimit("register:ip:" + ip, 10, 60);
        AuthResponse response = authService.register(request);
        sessionCookieService.setSessionCookies(httpRes, response.token());
        return response;
    }

    @PostMapping("/login")
    public AuthResponse login(@Valid @RequestBody LoginRequest request,
                              HttpServletRequest httpReq,
                              HttpServletResponse httpRes) {
        String ip = clientIpResolver.resolve(httpReq);
        String emailHash = hashIdentifier(request.email().trim().toLowerCase(Locale.ROOT));
        // Enforce independent per-IP and per-account limits so rotating IPs or shared NAT cannot bypass protection.
        checkAuthRateLimit("login:ip:" + ip, 30, 60);
        checkAuthRateLimit("login:acct:" + emailHash, 10, 60);
        AuthResponse response = authService.login(request);
        sessionCookieService.setSessionCookies(httpRes, response.token());
        return response;
    }

    @PostMapping("/logout")
    public Map<String, String> logout(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            HttpServletRequest httpReq,
            HttpServletResponse httpRes
    ) {
        String credential = sessionCookieService.resolveAuthHeader(httpReq, authHeader);
        authService.logout(credential);
        sessionCookieService.clearSessionCookies(httpRes);
        return Map.of("status", "logged_out");
    }

    @GetMapping("/me")
    public UserView me(
            @RequestHeader(value = "Authorization", required = false) String authHeader,
            HttpServletRequest httpReq
    ) {
        String credential = sessionCookieService.resolveAuthHeader(httpReq, authHeader);
        return authService.me(credential);
    }

    private void checkAuthRateLimit(String key, int maxRequests, int windowSeconds) {
        RateLimitResult rl = rateLimiter.checkStrict(key, maxRequests, windowSeconds);
        if (!rl.allowed()) {
            throw ApiException.tooManyRequests(
                    "RATE_LIMIT_EXCEEDED",
                    "Too many authentication attempts; retry after " + Math.max(1, rl.retryAfterMs() / 1000L) + "s"
            );
        }
    }

    private static String hashIdentifier(String normalized) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(normalized.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest).substring(0, 24);
        } catch (NoSuchAlgorithmException ex) {
            throw new IllegalStateException("SHA-256 unavailable", ex);
        }
    }
}
