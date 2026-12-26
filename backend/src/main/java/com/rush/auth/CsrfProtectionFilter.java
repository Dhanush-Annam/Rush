package com.rush.auth;

import com.rush.common.RequestCorrelationFilter;
import com.rush.config.RushProperties;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.util.AntPathMatcher;
import org.springframework.web.filter.OncePerRequestFilter;
import tools.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Protects cookie-authenticated state-changing requests against Cross-Site Request Forgery (CSRF).
 *
 * <p>Applies only when:
 * <ol>
 *   <li>Method is state-changing ({@code POST}, {@code PUT}, {@code PATCH}, {@code DELETE}).</li>
 *   <li>Path is under {@code /api/}.</li>
 *   <li>Request carries the {@code rush_session} cookie and NO explicit {@code Authorization} header
 *       (explicit bearer headers are never attached automatically by browsers).</li>
 * </ol>
 *
 * <p>Checks both:
 * <ul>
 *   <li>Origin/Referer matches the target host (or an explicitly configured allowed CORS origin).</li>
 *   <li>Double-submit token {@code X-CSRF-Token} matches {@code rush_csrf} cookie in constant time.</li>
 * </ul>
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 20)
public class CsrfProtectionFilter extends OncePerRequestFilter {

    private static final Set<String> UNSAFE_METHODS = Set.of("POST", "PUT", "PATCH", "DELETE");
    private static final AntPathMatcher ORIGIN_MATCHER = new AntPathMatcher();

    private final RushProperties properties;
    private final ObjectMapper objectMapper;

    public CsrfProtectionFilter(RushProperties properties, ObjectMapper objectMapper) {
        this.properties = properties;
        this.objectMapper = objectMapper;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request,
                                    HttpServletResponse response,
                                    FilterChain filterChain) throws ServletException, IOException {
        String method = request.getMethod() == null ? "" : request.getMethod().toUpperCase(Locale.ROOT);
        String uri = request.getRequestURI();

        if (!UNSAFE_METHODS.contains(method) || uri == null || !uri.startsWith("/api/")) {
            filterChain.doFilter(request, response);
            return;
        }

        // Explicit Authorization bearer clients are immune to browser cookie CSRF.
        String authHeader = request.getHeader("Authorization");
        if (authHeader != null && !authHeader.isBlank()) {
            filterChain.doFilter(request, response);
            return;
        }

        // Only enforce when the browser session cookie is attached.
        String sessionCookie = SessionCookieService.readCookie(request, SessionCookieService.SESSION_COOKIE);
        if (sessionCookie == null || sessionCookie.isBlank()) {
            filterChain.doFilter(request, response);
            return;
        }

        // Allow fresh credential login/register even if a stale cookie is present in the browser.
        if ("/api/auth/login".equals(uri) || "/api/auth/register".equals(uri)) {
            if (!isOriginAllowedIfPresent(request)) {
                writeForbidden(response, "CSRF_ORIGIN_MISMATCH", "Cross-origin authentication request rejected");
                return;
            }
            filterChain.doFilter(request, response);
            return;
        }

        // 1. Validate Origin (or Referer origin) strictly.
        if (!isOriginAllowed(request)) {
            writeForbidden(response, "CSRF_ORIGIN_MISMATCH", "Cross-origin state-changing request rejected");
            return;
        }

        // 2. Validate double-submit CSRF cookie == header in constant time.
        String csrfCookie = SessionCookieService.readCookie(request, SessionCookieService.CSRF_COOKIE);
        String csrfHeader = request.getHeader(SessionCookieService.CSRF_HEADER);
        if (csrfCookie == null || csrfCookie.isBlank()
                || csrfHeader == null || csrfHeader.isBlank()
                || !constantTimeEquals(csrfCookie.trim(), csrfHeader.trim())) {
            writeForbidden(response, "CSRF_TOKEN_INVALID", "Missing or invalid CSRF token");
            return;
        }

        filterChain.doFilter(request, response);
    }

    private boolean isOriginAllowedIfPresent(HttpServletRequest request) {
        String origin = request.getHeader("Origin");
        if (origin != null && !origin.isBlank()) {
            return matchesAllowedOrigin(request, origin.trim());
        }
        String referer = request.getHeader("Referer");
        if (referer != null && !referer.isBlank()) {
            String derived = extractOrigin(referer.trim());
            return derived != null && matchesAllowedOrigin(request, derived);
        }
        return true;
    }

    private boolean isOriginAllowed(HttpServletRequest request) {
        String origin = request.getHeader("Origin");
        if (origin != null && !origin.isBlank()) {
            return matchesAllowedOrigin(request, origin.trim());
        }
        String referer = request.getHeader("Referer");
        if (referer != null && !referer.isBlank()) {
            String derived = extractOrigin(referer.trim());
            return derived != null && matchesAllowedOrigin(request, derived);
        }
        return false;
    }

    private boolean matchesAllowedOrigin(HttpServletRequest request, String candidateOrigin) {
        if ("null".equalsIgnoreCase(candidateOrigin)) {
            return false;
        }
        URI candidate;
        try {
            candidate = URI.create(candidateOrigin);
        } catch (IllegalArgumentException ex) {
            return false;
        }
        if (candidate.getScheme() == null || candidate.getHost() == null) {
            return false;
        }

        String normalized = normalizeOrigin(candidate);

        // Compare against effective request origin (respecting Host & X-Forwarded-Proto behind TLS edge).
        String reqScheme = request.getHeader("X-Forwarded-Proto");
        if (reqScheme == null || reqScheme.isBlank()) {
            reqScheme = request.getScheme();
        } else {
            reqScheme = reqScheme.split(",")[0].trim();
        }
        String reqHost = request.getServerName();
        int reqPort = request.getServerPort();
        String hostHeader = request.getHeader("Host");
        if (hostHeader != null && !hostHeader.isBlank()) {
            String trimmedHost = hostHeader.trim();
            if (trimmedHost.startsWith("[")) {
                int endBracket = trimmedHost.indexOf(']');
                if (endBracket > 0) {
                    reqHost = trimmedHost.substring(0, endBracket + 1);
                    if (endBracket + 2 < trimmedHost.length() && trimmedHost.charAt(endBracket + 1) == ':') {
                        reqPort = parsePort(trimmedHost.substring(endBracket + 2), reqPort);
                    } else {
                        reqPort = defaultPort(reqScheme);
                    }
                }
            } else {
                int colon = trimmedHost.lastIndexOf(':');
                if (colon > 0) {
                    reqHost = trimmedHost.substring(0, colon);
                    reqPort = parsePort(trimmedHost.substring(colon + 1), reqPort);
                } else {
                    reqHost = trimmedHost;
                    reqPort = defaultPort(reqScheme);
                }
            }
        }
        String expectedOrigin = normalizeOrigin(reqScheme, reqHost, reqPort);
        if (normalized.equalsIgnoreCase(expectedOrigin)) {
            return true;
        }

        // Fall back to explicitly configured CORS allowed origin patterns.
        List<String> patterns = properties.cors().allowedOriginPatterns();
        for (String pattern : patterns) {
            if (pattern != null && !pattern.isBlank() && ORIGIN_MATCHER.match(pattern.trim().toLowerCase(Locale.ROOT), normalized.toLowerCase(Locale.ROOT))) {
                return true;
            }
        }
        return false;
    }

    private static String extractOrigin(String referer) {
        try {
            URI uri = URI.create(referer);
            if (uri.getScheme() == null || uri.getHost() == null) {
                return null;
            }
            return normalizeOrigin(uri);
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }

    private static String normalizeOrigin(URI uri) {
        return normalizeOrigin(uri.getScheme(), uri.getHost(), uri.getPort());
    }

    private static String normalizeOrigin(String scheme, String host, int port) {
        String s = scheme.toLowerCase(Locale.ROOT);
        String h = host.toLowerCase(Locale.ROOT);
        int def = defaultPort(s);
        if (port <= 0 || port == def) {
            return s + "://" + h;
        }
        return s + "://" + h + ":" + port;
    }

    private static int defaultPort(String scheme) {
        return "https".equalsIgnoreCase(scheme) ? 443 : 80;
    }

    private static int parsePort(String raw, int fallback) {
        try {
            return Integer.parseInt(raw.trim());
        } catch (NumberFormatException ex) {
            return fallback;
        }
    }

    private static boolean constantTimeEquals(String a, String b) {
        return MessageDigest.isEqual(
                a.getBytes(StandardCharsets.UTF_8),
                b.getBytes(StandardCharsets.UTF_8)
        );
    }

    private void writeForbidden(HttpServletResponse response, String code, String message) throws IOException {
        response.setStatus(HttpServletResponse.SC_FORBIDDEN);
        response.setContentType(MediaType.APPLICATION_PROBLEM_JSON_VALUE);
        response.setHeader("Cache-Control", "no-store");
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("type", "about:blank");
        body.put("title", code);
        body.put("status", 403);
        body.put("detail", message);
        body.put("code", code);
        body.put("timestamp", Instant.now().toString());
        String requestId = MDC.get(RequestCorrelationFilter.MDC_KEY);
        if (requestId != null && !requestId.isBlank()) {
            body.put("requestId", requestId);
        }
        objectMapper.writeValue(response.getWriter(), body);
    }
}
