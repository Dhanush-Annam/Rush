package com.rush.ops;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.stereotype.Repository;
import tools.jackson.databind.ObjectMapper;

import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

@Repository
public class AuditLogRepository {

    private static final Logger log = LoggerFactory.getLogger(AuditLogRepository.class);

    private final NamedParameterJdbcTemplate jdbc;
    private final ObjectMapper objectMapper;

    public AuditLogRepository(NamedParameterJdbcTemplate jdbc, ObjectMapper objectMapper) {
        this.jdbc = jdbc;
        this.objectMapper = objectMapper;
    }

    public record AuditLogView(
            long id,
            UUID actorId,
            String actorEmail,
            String action,
            String targetType,
            String targetId,
            String details,
            Instant createdAt
    ) {}

    public void record(UUID actorId, String actorEmail, String action, String targetType, String targetId, Map<String, Object> details) {
        try {
            String json = objectMapper.writeValueAsString(details == null ? Map.of() : details);
            jdbc.update("""
                    INSERT INTO audit_logs (actor_id, actor_email, action, target_type, target_id, details)
                    VALUES (:actorId, :actorEmail, :action, :targetType, :targetId, CAST(:details AS jsonb))
                    """, new MapSqlParameterSource()
                    .addValue("actorId", actorId)
                    .addValue("actorEmail", actorEmail)
                    .addValue("action", action)
                    .addValue("targetType", targetType)
                    .addValue("targetId", targetId)
                    .addValue("details", json));
        } catch (Exception ex) {
            log.warn("Failed to persist audit log action={} target={}: {}", action, targetId, ex.getMessage());
        }
    }

    public List<AuditLogView> findRecent(int limit) {
        int safeLimit = Math.min(Math.max(limit, 1), 200);
        return jdbc.query("""
                SELECT id, actor_id, actor_email, action, target_type, target_id, details::text AS details, created_at
                FROM audit_logs
                ORDER BY id DESC
                LIMIT :limit
                """, new MapSqlParameterSource("limit", safeLimit), (rs, i) -> {
            Timestamp ts = rs.getTimestamp("created_at");
            return new AuditLogView(
                    rs.getLong("id"),
                    rs.getObject("actor_id", UUID.class),
                    rs.getString("actor_email"),
                    rs.getString("action"),
                    rs.getString("target_type"),
                    rs.getString("target_id"),
                    rs.getString("details"),
                    ts == null ? null : ts.toInstant()
            );
        });
    }
}
