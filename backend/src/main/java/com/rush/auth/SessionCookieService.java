package com.rush.auth;

import com.rush.config.RushProperties;
import jakarta.servlet.http.Cookie;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.core.env.Environment;
import org.springframework.core.env.Profiles;
import org.springframework.http.HttpHeaders;
import org.springframework.http.ResponseCookie;
import org.springframework.stereotype.Component;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.security.SecureRandom;
import java.time.Duration;
import java.util.HexFormat;

/**
 * Manages browser session and double-submit CSRF cookies.
 *
 * <ul>
 *   <li>{@code rush_session}: {@code HttpOnly; SameSite=Lax; Path=/} (+ {@code Secure} in prod).</li>
 *   <li>{@code rush_csrf}: readable by SPA JavaScript for {@code X-CSRF-Token} echo;
 *       {@code SameSite=Lax; Path=/} (+ {@code Secure} in prod).</li>
 * </ul>
 * Explicit {@code Authorization: Bearer ...} headers always take precedence over cookies.
 */
@Component
public class SessionCookieService {

    public static final String SESSION_COOKIE = "rush_session";
    public static final String CSRF_COOKIE = "rush_csrf";
    public static final String CSRF_HEADER = "X-CSRF-Token";

    private static final SecureRandom RNG = new SecureRandom();
    private final RushProperties properties;
    private final boolean secureCookie;

    public SessionCookieService(RushProperties properties, Environment environment) {
        this.properties = properties;
        Boolean configured = properties.security().cookieSecure();
        boolean isProd = environment != null && environment.acceptsProfiles(Profiles.of("prod"));
        this.secureCookie = configured != null ? configured : isProd;
    }

    public boolean isSecureCookie() {
        return secureCookie;
    }

    public void setSessionCookies(HttpServletResponse response, String sessionToken) {
        long ttlSeconds = effectiveTtlSeconds();
        String csrfToken = generateCsrfToken();

        ResponseCookie session = ResponseCookie.from(SESSION_COOKIE, sessionToken)
                .httpOnly(true)
                .secure(secureCookie)
                .sameSite("Lax")
                .path("/")
                .maxAge(Duration.ofSeconds(ttlSeconds))
                .build();

        ResponseCookie csrf = ResponseCookie.from(CSRF_COOKIE, csrfToken)
                .httpOnly(false)
                .secure(secureCookie)
                .sameSite("Lax")
                .path("/")
                .maxAge(Duration.ofSeconds(ttlSeconds))
                .build();

        response.addHeader(HttpHeaders.SET_COOKIE, session.toString());
        response.addHeader(HttpHeaders.SET_COOKIE, csrf.toString());
    }

    public void clearSessionCookies(HttpServletResponse response) {
        ResponseCookie session = ResponseCookie.from(SESSION_COOKIE, "")
                .httpOnly(true)
                .secure(secureCookie)
                .sameSite("Lax")
                .path("/")
                .maxAge(Duration.ZERO)
                .build();

        ResponseCookie csrf = ResponseCookie.from(CSRF_COOKIE, "")
                .httpOnly(false)
                .secure(secureCookie)
                .sameSite("Lax")
                .path("/")
                .maxAge(Duration.ZERO)
                .build();

        response.addHeader(HttpHeaders.SET_COOKIE, session.toString());
        response.addHeader(HttpHeaders.SET_COOKIE, csrf.toString());
    }

    /**
     * Returns the explicit {@code Authorization} header when provided, or synthesizes a
     * {@code Bearer <cookie>} credential from {@value #SESSION_COOKIE} on the current servlet request.
     */
    public String resolveAuthHeader(String explicitAuthHeader) {
        if (explicitAuthHeader != null && !explicitAuthHeader.isBlank()) {
            return explicitAuthHeader;
        }
        HttpServletRequest current = currentRequest();
        if (current == null) {
            return null;
        }
        return resolveAuthHeader(current, null);
    }

    public String resolveAuthHeader(HttpServletRequest request, String explicitAuthHeader) {
        if (explicitAuthHeader != null && !explicitAuthHeader.isBlank()) {
            return explicitAuthHeader;
        }
        String cookieVal = readCookie(request, SESSION_COOKIE);
        if (cookieVal == null || cookieVal.isBlank()) {
            return null;
        }
        return "Bearer " + cookieVal.trim();
    }

    public static String readCookie(HttpServletRequest request, String name) {
        if (request == null) {
            return null;
        }
        Cookie[] cookies = request.getCookies();
        if (cookies == null) {
            return null;
        }
        for (Cookie cookie : cookies) {
            if (name.equals(cookie.getName())) {
                return cookie.getValue();
            }
        }
        return null;
    }

    public long effectiveTtlSeconds() {
        Integer configured = properties.security().sessionTtlSeconds();
        return configured == null ? 7200L : configured.longValue();
    }

    private static String generateCsrfToken() {
        byte[] buf = new byte[32];
        RNG.nextBytes(buf);
        return HexFormat.of().formatHex(buf);
    }

    private static HttpServletRequest currentRequest() {
        if (RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attrs) {
            return attrs.getRequest();
        }
        return null;
    }
}
