-- Add a 6th catalog event so the 3-column catalog grid is balanced (2x3) with distinct categories.

INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user, description, organizer, status, currency)
VALUES (
    '66666666-6666-6666-6666-666666666666',
    'sunset-acoustic-sessions',
    'Sunset Acoustic Sessions',
    'Skyline Terrace, Westside',
    'CONCERT',
    now() + interval '27 days',
    now() - interval '1 hour',
    64,
    2,
    'Intimate sunset acoustic set limited to 64 seated guests. Strict 2-seat cap per account with instant QR pass delivery after confirmation.',
    'Soundcraft Collective',
    'LIVE',
    'INR'
) ON CONFLICT (id) DO NOTHING;

INSERT INTO seats (id, event_id, seat_code, section, row_label, seat_number, price_cents)
SELECT
    gen_random_uuid(),
    '66666666-6666-6666-6666-666666666666',
    chr(64 + r) || c,
    CASE WHEN r <= 2 THEN 'FRONT ROW' ELSE 'TERRACE' END,
    chr(64 + r),
    c,
    CASE WHEN r <= 2 THEN 149900 ELSE 79900 END
FROM generate_series(1, 8) AS r
CROSS JOIN generate_series(1, 8) AS c
ON CONFLICT (event_id, seat_code) DO NOTHING;
