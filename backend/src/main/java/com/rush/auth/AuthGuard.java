package com.rush.auth;

import com.rush.auth.AuthTokenService.Claims;
import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/**
 * Centralized authentication, role-based access control (RBAC), and ownership guard.
 * Accepts explicit {@code Authorization: Bearer} headers (taking precedence) or the
 * {@code HttpOnly} {@code rush_session} cookie resolved from the active servlet request.
 */
@Component
public class AuthGuard {

    private final AuthTokenService tokenService;
    private final RushProperties properties;
    private final SessionCookieService sessionCookieService;

    @Autowired
    public AuthGuard(AuthTokenService tokenService,
                     RushProperties properties,
                     SessionCookieService sessionCookieService) {
        this.tokenService = tokenService;
        this.properties = properties;
        this.sessionCookieService = sessionCookieService;
    }

    public AuthGuard(AuthTokenService tokenService, RushProperties properties) {
        this(tokenService, properties, null);
    }

    public String resolveCredential(String explicitAuthHeader) {
        if (sessionCookieService != null) {
            return sessionCookieService.resolveAuthHeader(explicitAuthHeader);
        }
        return (explicitAuthHeader != null && !explicitAuthHeader.isBlank()) ? explicitAuthHeader : null;
    }

    public Claims requireAuthenticated(String authHeader) {
        return tokenService.verify(resolveCredential(authHeader));
    }

    public Claims requireAdmin(String authHeader) {
        Claims claims = tokenService.verify(resolveCredential(authHeader));
        if (!"ADMIN".equals(claims.role())) {
            throw ApiException.forbidden("ADMIN_REQUIRED", "Organizer (ADMIN) role required for this action");
        }
        return claims;
    }

    /**
     * In strict mode (rush.security.enforce-auth=true), always requires a valid session
     * belonging to {@code targetUserId} or an ADMIN. In local dev sandbox mode, allows unauthenticated
     * calls for frictionless exploration, while still preventing spoofing whenever a credential IS provided.
     */
    public void verifyOwnershipIfRequired(String authHeader, String targetUserId) {
        String credential = resolveCredential(authHeader);
        boolean hasCredential = credential != null && !credential.isBlank();
        if (!properties.security().enforceAuth() && !hasCredential) {
            return;
        }
        Claims claims = tokenService.verify(credential);
        if ("ADMIN".equals(claims.role())) {
            return;
        }
        boolean matchesEmail = claims.email() != null && claims.email().equalsIgnoreCase(targetUserId);
        boolean matchesSub = claims.sub() != null && claims.sub().toString().equals(targetUserId);
        if (!matchesEmail && !matchesSub) {
            throw ApiException.forbidden("FORBIDDEN_RESOURCE", "You do not have permission to access this user's resources");
        }
    }

    /**
     * Strict self-ownership check for mutations such as demo checkout where even an ADMIN
     * must not act on behalf of another user's reservation.
     * In local dev mode with no session credential, allows guest exploration.
     */
    public Claims verifySelfOwnershipIfRequired(String authHeader, String targetUserId) {
        String credential = resolveCredential(authHeader);
        boolean hasCredential = credential != null && !credential.isBlank();
        if (!properties.security().enforceAuth() && !hasCredential) {
            return null;
        }
        Claims claims = tokenService.verify(credential);
        boolean matchesEmail = claims.email() != null && claims.email().equalsIgnoreCase(targetUserId);
        boolean matchesSub = claims.sub() != null && claims.sub().toString().equals(targetUserId);
        if (!matchesEmail && !matchesSub) {
            throw ApiException.forbidden("FORBIDDEN_RESOURCE", "You do not have permission to act on this user's reservation");
        }
        return claims;
    }

    public boolean isStrictAuthEnforced() {
        return properties.security().enforceAuth();
    }
}
