-- Seed deterministic demo events for immediate local exploration and k6 benchmarks.

-- 1) 100-seat high-contention arena (10 rows x 10 cols) — ideal for "1000 users vs 100 seats"
INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user)
VALUES (
    '11111111-1111-1111-1111-111111111111',
    'rush-arena-100',
    'Rush Arena Showcase (100 Seats)',
    'Main Hall A',
    'CONCERT',
    now() + interval '30 days',
    now() - interval '1 hour',
    100,
    4
) ON CONFLICT (id) DO NOTHING;

INSERT INTO seats (id, event_id, seat_code, section, row_label, seat_number, price_cents)
SELECT
    gen_random_uuid(),
    '11111111-1111-1111-1111-111111111111',
    chr(64 + r) || c,
    CASE WHEN r <= 3 THEN 'VIP' WHEN r <= 7 THEN 'GOLD' ELSE 'SILVER' END,
    chr(64 + r),
    c,
    CASE WHEN r <= 3 THEN 250000 WHEN r <= 7 THEN 150000 ELSE 80000 END
FROM generate_series(1, 10) AS r
CROSS JOIN generate_series(1, 10) AS c
ON CONFLICT (event_id, seat_code) DO NOTHING;

-- 2) 60-seat Creative Design Workshop (6 rows x 10 cols) — free registration demo
INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user)
VALUES (
    '22222222-2222-2222-2222-222222222222',
    'creative-design-workshop',
    'Creative Design Workshop',
    'Northside Arts Studio',
    'WORKSHOP',
    now() + interval '14 days',
    now() - interval '1 hour',
    60,
    1
) ON CONFLICT (id) DO NOTHING;

INSERT INTO seats (id, event_id, seat_code, section, row_label, seat_number, price_cents)
SELECT
    gen_random_uuid(),
    '22222222-2222-2222-2222-222222222222',
    chr(64 + r) || c,
    'GENERAL',
    chr(64 + r),
    c,
    0
FROM generate_series(1, 6) AS r
CROSS JOIN generate_series(1, 10) AS c
ON CONFLICT (event_id, seat_code) DO NOTHING;
