package com.rush.auth;

import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Component;

import java.util.UUID;

/**
 * Seeds default demo accounts idempotently using real salted PBKDF2 hashes.
 * Automatically disabled in production when rush.seed-demo-users=false.
 */
@Component
@ConditionalOnProperty(name = "rush.seed-demo-users", havingValue = "true", matchIfMissing = true)
public class DemoUserSeeder implements ApplicationRunner {

    private final NamedParameterJdbcTemplate jdbc;

    public DemoUserSeeder(NamedParameterJdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    @Override
    public void run(ApplicationArguments args) {
        seedAccount(
                UUID.fromString("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"),
                "organizer@rush.local",
                "Rush Organizer",
                "organizer123",
                "ADMIN"
        );
        seedAccount(
                UUID.fromString("bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"),
                "attendee@rush.local",
                "Demo Attendee",
                "rush1234",
                "USER"
        );
    }

    private void seedAccount(UUID id, String email, String name, String password, String role) {
        Integer count = jdbc.queryForObject(
                "SELECT COUNT(*) FROM users WHERE email = :email",
                new MapSqlParameterSource("email", email),
                Integer.class
        );
        if (count != null && count > 0) {
            return;
        }
        jdbc.update("""
                INSERT INTO users (id, email, display_name, password_hash, role)
                VALUES (:id, :email, :name, :hash, :role)
                ON CONFLICT (email) DO NOTHING
                """, new MapSqlParameterSource()
                .addValue("id", id)
                .addValue("email", email)
                .addValue("name", name)
                .addValue("hash", PasswordHasher.hash(password))
                .addValue("role", role));
    }
}
