package com.rush.auth;

import com.rush.auth.AuthTokenService.Claims;
import com.rush.common.ApiException;
import com.rush.config.RushProperties;
import org.springframework.stereotype.Component;

/**
 * Centralized authentication, role-based access control (RBAC), and ownership guard.
 */
@Component
public class AuthGuard {

    private final AuthTokenService tokenService;
    private final RushProperties properties;

    public AuthGuard(AuthTokenService tokenService, RushProperties properties) {
        this.tokenService = tokenService;
        this.properties = properties;
    }

    public Claims requireAuthenticated(String authHeader) {
        return tokenService.verify(authHeader);
    }

    public Claims requireAdmin(String authHeader) {
        Claims claims = tokenService.verify(authHeader);
        if (!"ADMIN".equals(claims.role())) {
            throw ApiException.forbidden("ADMIN_REQUIRED", "Organizer (ADMIN) role required for this action");
        }
        return claims;
    }

    /**
     * In strict mode (rush.security.enforce-auth=true), always requires a valid Bearer token
     * belonging to {@code targetUserId} or an ADMIN. In local dev sandbox mode, allows unauthenticated
     * calls for frictionless exploration, while still preventing spoofing whenever a token IS provided.
     */
    public void verifyOwnershipIfRequired(String authHeader, String targetUserId) {
        boolean hasHeader = authHeader != null && !authHeader.isBlank();
        if (!properties.security().enforceAuth() && !hasHeader) {
            return;
        }
        Claims claims = tokenService.verify(authHeader);
        if ("ADMIN".equals(claims.role())) {
            return;
        }
        boolean matchesEmail = claims.email() != null && claims.email().equalsIgnoreCase(targetUserId);
        boolean matchesSub = claims.sub() != null && claims.sub().toString().equals(targetUserId);
        if (!matchesEmail && !matchesSub) {
            throw ApiException.forbidden("FORBIDDEN_RESOURCE", "You do not have permission to access this user's resources");
        }
    }

    public boolean isStrictAuthEnforced() {
        return properties.security().enforceAuth();
    }
}
