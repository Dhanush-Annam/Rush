-- Replace seeded demo fixture presentation fields with generic, non-affiliated listings.
-- Safe and idempotent on both fresh databases and existing databases upgrading from older seeds:
-- targets only the 6 deterministic built-in fixture UUIDs (created_by IS NULL) and leaves seats,
-- reservations, payments, tickets, pricing, caps, statuses, timestamps, and organizer-created
-- events untouched.

UPDATE events
SET name        = 'Rush Arena Showcase',
    venue       = 'Main Hall A',
    category    = 'CONCERT',
    organizer   = 'Rush Live',
    description = 'High-capacity 100-seat arena showcase layout with tiered VIP, Gold, and Silver seating sections.'
WHERE id = '11111111-1111-1111-1111-111111111111'
  AND created_by IS NULL;

UPDATE events
SET slug        = 'creative-design-workshop',
    name        = 'Creative Design Workshop',
    venue       = 'Northside Arts Studio',
    category    = 'WORKSHOP',
    organizer   = 'Community Arts Studio',
    description = 'Hands-on layout, typography, and digital media workshop hosted by a community arts studio. Free limited-seat registration.'
WHERE id = '22222222-2222-2222-2222-222222222222'
  AND created_by IS NULL;

UPDATE events
SET slug        = 'city-lights-live',
    name        = 'City Lights Live',
    venue       = 'Open Air Amphitheatre',
    category    = 'FESTIVAL',
    organizer   = 'City Lights Presents',
    description = 'An open-air evening showcase featuring live music sets under the stars. Reserve your exact seat with a scannable digital pass.'
WHERE id = '33333333-3333-3333-3333-333333333333'
  AND created_by IS NULL;

UPDATE events
SET slug        = 'riverside-t20-night',
    name        = 'Riverside T20 Night',
    venue       = 'Riverside Stadium, North Pavilion',
    category    = 'SPORTS',
    organizer   = 'Riverside Box Office',
    description = 'Evening T20 match seating in the North Pavilion with live seat selection and a 2-seat limit per account.'
WHERE id = '44444444-4444-4444-4444-444444444444'
  AND created_by IS NULL;

UPDATE events
SET slug        = 'futuremakers-tech-summit',
    name        = 'Futuremakers Tech Summit',
    venue       = 'Civic Tech Convention Hall',
    category    = 'CONFERENCE',
    organizer   = 'Futuremakers Collective',
    description = 'Single-track conference on practical software architecture, reliable systems, and modern product engineering.'
WHERE id = '55555555-5555-5555-5555-555555555555'
  AND created_by IS NULL;

UPDATE events
SET slug        = 'sunset-acoustic-sessions',
    name        = 'Sunset Acoustic Sessions',
    venue       = 'Skyline Terrace, Westside',
    category    = 'CONCERT',
    organizer   = 'Westside Live',
    description = 'An intimate sunset acoustic session for 64 seated guests. Pick your spot and receive a scannable digital pass after confirmation.'
WHERE id = '66666666-6666-6666-6666-666666666666'
  AND created_by IS NULL;

-- Update only the seeded local demo attendee display name if present; never modifies real users.
UPDATE users
SET display_name = 'Demo Attendee'
WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'
  AND email = 'attendee@rush.local'
  AND role = 'USER'
  AND display_name <> 'Demo Attendee';
