-- Production hygiene: immutable audit trail for privileged actions and operational indexes.

CREATE TABLE audit_logs (
    id          BIGSERIAL    PRIMARY KEY,
    actor_id    UUID         NULL,
    actor_email VARCHAR(180) NOT NULL,
    action      VARCHAR(80)  NOT NULL,
    target_type VARCHAR(40)  NOT NULL,
    target_id   VARCHAR(120) NULL,
    details     JSONB        NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_logs_created_at ON audit_logs (created_at DESC);
CREATE INDEX idx_audit_logs_action ON audit_logs (action, created_at DESC);

-- Operational & cleanup indexes missing from initial schema
CREATE INDEX IF NOT EXISTS idx_idempotency_expires_at ON idempotency_keys (expires_at);
CREATE INDEX IF NOT EXISTS idx_outbox_status_created ON outbox_events (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_status_created ON payments (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_reservations_created_at ON reservations (created_at DESC);
