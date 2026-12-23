-- Rush Core Schema (PostgreSQL 17)
-- Design invariant: PostgreSQL is the single source of truth for seat ownership,
-- reservation confirmation, payment recording, idempotency, and outbox durability.

CREATE TABLE events (
    id                 UUID PRIMARY KEY,
    slug               VARCHAR(100) NOT NULL UNIQUE,
    name               VARCHAR(200) NOT NULL,
    venue              VARCHAR(200) NOT NULL,
    category           VARCHAR(50)  NOT NULL,
    starts_at          TIMESTAMPTZ  NOT NULL,
    sale_starts_at     TIMESTAMPTZ  NOT NULL,
    total_seats        INT          NOT NULL CHECK (total_seats > 0),
    max_seats_per_user INT          NOT NULL DEFAULT 4 CHECK (max_seats_per_user > 0),
    created_at         TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE seats (
    id          UUID         PRIMARY KEY,
    event_id    UUID         NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    seat_code   VARCHAR(20)  NOT NULL,
    section     VARCHAR(50)  NOT NULL,
    row_label   VARCHAR(10)  NOT NULL,
    seat_number INT          NOT NULL CHECK (seat_number > 0),
    price_cents INT          NOT NULL CHECK (price_cents >= 0),
    status      VARCHAR(20)  NOT NULL DEFAULT 'AVAILABLE',
    hold_token  UUID         NULL,
    held_by     VARCHAR(100) NULL,
    held_until  TIMESTAMPTZ  NULL,
    version     BIGINT       NOT NULL DEFAULT 0,
    updated_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT uq_event_seat_code UNIQUE (event_id, seat_code),
    CONSTRAINT chk_seat_status CHECK (status IN ('AVAILABLE', 'HELD', 'BOOKED')),
    CONSTRAINT chk_seat_held_fields CHECK (
        (status = 'HELD' AND hold_token IS NOT NULL AND held_by IS NOT NULL AND held_until IS NOT NULL)
        OR (status <> 'HELD')
    )
);

CREATE INDEX idx_seats_event_status ON seats (event_id, status);
CREATE INDEX idx_seats_expired_holds ON seats (held_until) WHERE status = 'HELD';

CREATE TABLE reservations (
    id           UUID         PRIMARY KEY,
    event_id     UUID         NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    seat_id      UUID         NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
    user_id      VARCHAR(100) NOT NULL,
    hold_token   UUID         NOT NULL UNIQUE,
    status       VARCHAR(30)  NOT NULL,
    price_cents  INT          NOT NULL CHECK (price_cents >= 0),
    strategy     VARCHAR(40)  NOT NULL,
    expires_at   TIMESTAMPTZ  NOT NULL,
    confirmed_at TIMESTAMPTZ  NULL,
    released_at  TIMESTAMPTZ  NULL,
    created_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT chk_reservation_status CHECK (
        status IN ('HELD', 'CONFIRMED', 'EXPIRED', 'RELEASED', 'PAYMENT_FAILED', 'REFUND_REQUIRED')
    )
);

-- Hard belt-and-suspenders invariant: mathematically impossible to confirm two reservations for one seat.
CREATE UNIQUE INDEX uq_confirmed_reservation_per_seat
    ON reservations (seat_id)
    WHERE status = 'CONFIRMED';

CREATE INDEX idx_reservations_event_user_status ON reservations (event_id, user_id, status);
CREATE INDEX idx_reservations_expiry ON reservations (expires_at) WHERE status = 'HELD';

CREATE TABLE payments (
    id                  UUID         PRIMARY KEY,
    reservation_id      UUID         NOT NULL REFERENCES reservations(id) ON DELETE CASCADE,
    provider_payment_id VARCHAR(120) NOT NULL UNIQUE,
    amount_cents        INT          NOT NULL CHECK (amount_cents >= 0),
    status              VARCHAR(30)  NOT NULL,
    failure_reason      VARCHAR(200) NULL,
    created_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT chk_payment_status CHECK (
        status IN ('SUCCEEDED', 'FAILED', 'REFUND_REQUIRED', 'REFUNDED')
    )
);

CREATE INDEX idx_payments_reservation ON payments (reservation_id);

CREATE TABLE tickets (
    id             UUID         PRIMARY KEY,
    ticket_code    VARCHAR(64)  NOT NULL UNIQUE,
    reservation_id UUID         NOT NULL UNIQUE REFERENCES reservations(id) ON DELETE CASCADE,
    event_id       UUID         NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    seat_id        UUID         NOT NULL REFERENCES seats(id) ON DELETE CASCADE,
    user_id        VARCHAR(100) NOT NULL,
    seat_code      VARCHAR(20)  NOT NULL,
    issued_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    -- Physical guarantee: zero double tickets per seat even if upstream code regresses.
    CONSTRAINT uq_ticket_event_seat UNIQUE (event_id, seat_id)
);

CREATE INDEX idx_tickets_event ON tickets (event_id);
CREATE INDEX idx_tickets_user ON tickets (user_id);

CREATE TABLE outbox_events (
    id              BIGSERIAL    PRIMARY KEY,
    event_type      VARCHAR(60)  NOT NULL,
    aggregate_type  VARCHAR(40)  NOT NULL,
    aggregate_id    UUID         NOT NULL,
    payload         JSONB        NOT NULL,
    status          VARCHAR(20)  NOT NULL DEFAULT 'PENDING',
    attempts        INT          NOT NULL DEFAULT 0,
    max_attempts    INT          NOT NULL DEFAULT 5,
    next_attempt_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    last_error      TEXT         NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    published_at    TIMESTAMPTZ  NULL,
    CONSTRAINT chk_outbox_status CHECK (status IN ('PENDING', 'PUBLISHED', 'FAILED'))
);

CREATE INDEX idx_outbox_pending
    ON outbox_events (next_attempt_at, id)
    WHERE status = 'PENDING';

CREATE TABLE idempotency_keys (
    scope           VARCHAR(80)  NOT NULL,
    idempotency_key VARCHAR(160) NOT NULL,
    request_hash    VARCHAR(64)  NOT NULL,
    status          VARCHAR(20)  NOT NULL,
    response_status INT          NULL,
    response_body   JSONB        NULL,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    expires_at      TIMESTAMPTZ  NOT NULL DEFAULT (now() + interval '24 hours'),
    PRIMARY KEY (scope, idempotency_key),
    CONSTRAINT chk_idempotency_status CHECK (status IN ('IN_PROGRESS', 'COMPLETED'))
);
