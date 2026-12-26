-- Production domain extensions: users/auth, richer event metadata, persistent simulation runs.

CREATE TABLE users (
    id            UUID         PRIMARY KEY,
    email         VARCHAR(180) NOT NULL UNIQUE,
    display_name  VARCHAR(120) NOT NULL,
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(20)  NOT NULL DEFAULT 'USER',
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    CONSTRAINT chk_user_role CHECK (role IN ('USER', 'ADMIN'))
);

ALTER TABLE events
    ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS organizer   VARCHAR(160) NOT NULL DEFAULT 'Rush Live',
    ADD COLUMN IF NOT EXISTS status      VARCHAR(24)  NOT NULL DEFAULT 'LIVE',
    ADD COLUMN IF NOT EXISTS currency    VARCHAR(8)   NOT NULL DEFAULT 'INR',
    ADD COLUMN IF NOT EXISTS created_by  UUID         NULL REFERENCES users(id);

ALTER TABLE events
    ADD CONSTRAINT chk_event_status CHECK (status IN ('DRAFT', 'SCHEDULED', 'LIVE', 'SOLD_OUT', 'ENDED'));

CREATE TABLE simulation_runs (
    id                          UUID             PRIMARY KEY,
    event_id                    UUID             NOT NULL REFERENCES events(id) ON DELETE CASCADE,
    scenario                    VARCHAR(40)      NOT NULL,
    strategy                    VARCHAR(40)      NOT NULL,
    virtual_users               INT              NOT NULL,
    total_requests              INT              NOT NULL,
    successful_holds            INT              NOT NULL,
    rejected_holds              INT              NOT NULL,
    confirmed_bookings          INT              NOT NULL,
    failed_payments             INT              NOT NULL,
    refund_required_payments    INT              NOT NULL,
    duplicate_replays           INT              NOT NULL,
    simulated_crashes_recovered INT              NOT NULL,
    tickets_issued              INT              NOT NULL,
    oversold_seats              INT              NOT NULL,
    duration_ms                 DOUBLE PRECISION NOT NULL,
    requests_per_second         DOUBLE PRECISION NOT NULL,
    p50_latency_ms              DOUBLE PRECISION NOT NULL,
    p95_latency_ms              DOUBLE PRECISION NOT NULL,
    p99_latency_ms              DOUBLE PRECISION NOT NULL,
    notes                       JSONB            NOT NULL DEFAULT '[]'::jsonb,
    completed_at                TIMESTAMPTZ      NOT NULL DEFAULT now()
);

CREATE INDEX idx_simulation_runs_completed_at ON simulation_runs (completed_at DESC);
CREATE INDEX idx_simulation_runs_event ON simulation_runs (event_id);

-- Enrich existing seeded events with real copy & organizer metadata
UPDATE events
SET description = 'High-capacity 100-seat arena showcase layout with tiered VIP, Gold, and Silver seating sections.',
    organizer   = 'Rush Live',
    status      = 'LIVE'
WHERE id = '11111111-1111-1111-1111-111111111111';

UPDATE events
SET description = 'Hands-on layout, typography, and digital media workshop hosted by a community arts studio. Free limited-seat registration.',
    organizer   = 'Community Arts Studio',
    status      = 'LIVE'
WHERE id = '22222222-2222-2222-2222-222222222222';

-- 3) City Lights Live (120 seats: 10 x 12)
INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user, description, organizer, status, currency)
VALUES (
    '33333333-3333-3333-3333-333333333333',
    'city-lights-live',
    'City Lights Live',
    'Open Air Amphitheatre',
    'FESTIVAL',
    now() + interval '42 days',
    now() - interval '2 hours',
    120,
    4,
    'An open-air evening showcase featuring live music sets under the stars. Reserve your exact seat with a scannable digital pass.',
    'City Lights Presents',
    'LIVE',
    'INR'
) ON CONFLICT (id) DO NOTHING;

INSERT INTO seats (id, event_id, seat_code, section, row_label, seat_number, price_cents)
SELECT
    gen_random_uuid(),
    '33333333-3333-3333-3333-333333333333',
    chr(64 + r) || c,
    CASE WHEN r <= 2 THEN 'FRONT PIT' WHEN r <= 6 THEN 'MAIN STAND' ELSE 'BALCONY' END,
    chr(64 + r),
    c,
    CASE WHEN r <= 2 THEN 199900 WHEN r <= 6 THEN 99900 ELSE 49900 END
FROM generate_series(1, 10) AS r
CROSS JOIN generate_series(1, 12) AS c
ON CONFLICT (event_id, seat_code) DO NOTHING;

-- 4) Riverside T20 Night (96 seats: 8 x 12)
INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user, description, organizer, status, currency)
VALUES (
    '44444444-4444-4444-4444-444444444444',
    'riverside-t20-night',
    'Riverside T20 Night',
    'Riverside Stadium, North Pavilion',
    'SPORTS',
    now() + interval '19 days',
    now() - interval '30 minutes',
    96,
    2,
    'Evening T20 match seating in the North Pavilion with live seat selection and a 2-seat limit per account.',
    'Riverside Box Office',
    'LIVE',
    'INR'
) ON CONFLICT (id) DO NOTHING;

INSERT INTO seats (id, event_id, seat_code, section, row_label, seat_number, price_cents)
SELECT
    gen_random_uuid(),
    '44444444-4444-4444-4444-444444444444',
    chr(64 + r) || c,
    CASE WHEN r <= 2 THEN 'CLUB LOUNGE' WHEN r <= 5 THEN 'LOWER TIER' ELSE 'UPPER TIER' END,
    chr(64 + r),
    c,
    CASE WHEN r <= 2 THEN 650000 WHEN r <= 5 THEN 320000 ELSE 180000 END
FROM generate_series(1, 8) AS r
CROSS JOIN generate_series(1, 12) AS c
ON CONFLICT (event_id, seat_code) DO NOTHING;

-- 5) Futuremakers Tech Summit (80 seats: 8 x 10)
INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user, description, organizer, status, currency)
VALUES (
    '55555555-5555-5555-5555-555555555555',
    'futuremakers-tech-summit',
    'Futuremakers Tech Summit',
    'Civic Tech Convention Hall',
    'CONFERENCE',
    now() + interval '65 days',
    now() + interval '1 day',
    80,
    2,
    'Single-track conference on practical software architecture, reliable systems, and modern product engineering.',
    'Futuremakers Collective',
    'SCHEDULED',
    'INR'
) ON CONFLICT (id) DO NOTHING;

INSERT INTO seats (id, event_id, seat_code, section, row_label, seat_number, price_cents)
SELECT
    gen_random_uuid(),
    '55555555-5555-5555-5555-555555555555',
    chr(64 + r) || c,
    CASE WHEN r <= 2 THEN 'EXECUTIVE' ELSE 'DELEGATE' END,
    chr(64 + r),
    c,
    CASE WHEN r <= 2 THEN 450000 ELSE 220000 END
FROM generate_series(1, 8) AS r
CROSS JOIN generate_series(1, 10) AS c
ON CONFLICT (event_id, seat_code) DO NOTHING;
