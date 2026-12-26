package com.rush.auth;

import com.rush.auth.AuthTokenService.Claims;
import com.rush.common.ApiException;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.Locale;
import java.util.UUID;

@Service
public class AuthService {

    // Computed once at startup so login for non-existent emails burns equivalent PBKDF2 CPU time.
    private static final String DUMMY_HASH = PasswordHasher.hash("rush-timing-equalizer-sentinel");

    private final NamedParameterJdbcTemplate jdbc;
    private final AuthTokenService tokenService;

    public AuthService(NamedParameterJdbcTemplate jdbc, AuthTokenService tokenService) {
        this.jdbc = jdbc;
        this.tokenService = tokenService;
    }

    public record RegisterRequest(
            @NotBlank @Email @Size(max = 180) String email,
            @NotBlank @Size(min = 2, max = 80) String displayName,
            @NotBlank @Size(min = 8, max = 100) String password
    ) {}

    public record LoginRequest(
            @NotBlank @Email @Size(max = 180) String email,
            @NotBlank @Size(max = 100) String password
    ) {}

    public record UserView(UUID id, String email, String displayName, String role) {}

    public record AuthResponse(String token, UserView user) {}

    public AuthResponse register(RegisterRequest req) {
        String email = req.email().trim().toLowerCase(Locale.ROOT);
        String displayName = req.displayName().trim();
        UUID id = UUID.randomUUID();
        String hash = PasswordHasher.hash(req.password());

        try {
            jdbc.update("""
                    INSERT INTO users (id, email, display_name, password_hash, role)
                    VALUES (:id, :email, :displayName, :hash, 'USER')
                    """, new MapSqlParameterSource()
                    .addValue("id", id)
                    .addValue("email", email)
                    .addValue("displayName", displayName)
                    .addValue("hash", hash));
        } catch (DuplicateKeyException ex) {
            throw ApiException.conflict("EMAIL_ALREADY_EXISTS", "An account with this email already exists");
        }

        String token = tokenService.issue(id, email, displayName, "USER");
        return new AuthResponse(token, new UserView(id, email, displayName, "USER"));
    }

    public AuthResponse login(LoginRequest req) {
        String email = req.email().trim().toLowerCase(Locale.ROOT);
        List<UserRow> rows = jdbc.query("""
                SELECT id, email, display_name, password_hash, role
                FROM users
                WHERE email = :email
                """, new MapSqlParameterSource("email", email), (rs, i) -> new UserRow(
                rs.getObject("id", UUID.class),
                rs.getString("email"),
                rs.getString("display_name"),
                rs.getString("password_hash"),
                rs.getString("role")
        ));
        if (rows.isEmpty()) {
            PasswordHasher.verify(req.password(), DUMMY_HASH);
            throw ApiException.unauthorized("INVALID_CREDENTIALS", "Invalid email or password");
        }
        UserRow u = rows.getFirst();
        if (!PasswordHasher.verify(req.password(), u.passwordHash())) {
            throw ApiException.unauthorized("INVALID_CREDENTIALS", "Invalid email or password");
        }
        String token = tokenService.issue(u.id(), u.email(), u.displayName(), u.role());
        return new AuthResponse(token, new UserView(u.id(), u.email(), u.displayName(), u.role()));
    }

    public UserView me(String authorizationHeader) {
        Claims c = tokenService.verify(authorizationHeader);
        return new UserView(c.sub(), c.email(), c.name(), c.role());
    }

    public void logout(String authorizationHeader) {
        tokenService.revoke(authorizationHeader);
    }

    private record UserRow(UUID id, String email, String displayName, String passwordHash, String role) {}
}
