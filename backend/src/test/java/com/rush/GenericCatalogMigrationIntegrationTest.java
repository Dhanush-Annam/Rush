package com.rush;

import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;

import javax.sql.DataSource;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

@SpringBootTest
@Import(TestcontainersConfiguration.class)
@TestPropertySource(properties = {
        "rush.queue.auto-promote-enabled=false",
        "rush.outbox.enabled=false",
        "rush.reaper.enabled=false"
})
class GenericCatalogMigrationIntegrationTest {

    private static final List<String> FORBIDDEN_TERMS = List.of(
            "college", "university", "campus", "hostel", "exploitation", "ctf", "cultural committee", "systems guild"
    );

    private static final Map<String, Integer> EXPECTED_FIXTURE_SEAT_COUNTS = buildExpectedFixtureSeatCounts();
    private static final int EXPECTED_FIXTURE_SEAT_TOTAL = 520;

    private static Map<String, Integer> buildExpectedFixtureSeatCounts() {
        Map<String, Integer> counts = new LinkedHashMap<>();
        counts.put("11111111-1111-1111-1111-111111111111", 100);
        counts.put("22222222-2222-2222-2222-222222222222", 60);
        counts.put("33333333-3333-3333-3333-333333333333", 120);
        counts.put("44444444-4444-4444-4444-444444444444", 96);
        counts.put("55555555-5555-5555-5555-555555555555", 80);
        counts.put("66666666-6666-6666-6666-666666666666", 64);
        return Map.copyOf(counts);
    }

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private DataSource dataSource;

    @Test
    void freshSchemaSeedsSixGenericEventsWithoutCollegeOrPersonalIdentifiers() {
        List<Map<String, Object>> events = jdbc.queryForList("""
                SELECT id, slug, name, venue, category, organizer, description,
                       total_seats, max_seats_per_user, status, currency
                FROM events
                WHERE id IN (
                    '11111111-1111-1111-1111-111111111111',
                    '22222222-2222-2222-2222-222222222222',
                    '33333333-3333-3333-3333-333333333333',
                    '44444444-4444-4444-4444-444444444444',
                    '55555555-5555-5555-5555-555555555555',
                    '66666666-6666-6666-6666-666666666666'
                )
                ORDER BY id
                """);

        assertThat(events).hasSize(6);

        assertThat(events.get(0))
                .containsEntry("slug", "rush-arena-100")
                .containsEntry("name", "Rush Arena Showcase")
                .containsEntry("category", "CONCERT")
                .containsEntry("total_seats", 100)
                .containsEntry("max_seats_per_user", 4)
                .containsEntry("status", "LIVE");

        assertThat(events.get(1))
                .containsEntry("slug", "creative-design-workshop")
                .containsEntry("name", "Creative Design Workshop")
                .containsEntry("venue", "Northside Arts Studio")
                .containsEntry("category", "WORKSHOP")
                .containsEntry("organizer", "Community Arts Studio")
                .containsEntry("total_seats", 60)
                .containsEntry("max_seats_per_user", 1)
                .containsEntry("status", "LIVE");

        assertThat(events.get(2))
                .containsEntry("slug", "city-lights-live")
                .containsEntry("name", "City Lights Live")
                .containsEntry("category", "FESTIVAL")
                .containsEntry("organizer", "City Lights Presents")
                .containsEntry("total_seats", 120)
                .containsEntry("max_seats_per_user", 4)
                .containsEntry("status", "LIVE");

        assertThat(events.get(3))
                .containsEntry("slug", "riverside-t20-night")
                .containsEntry("name", "Riverside T20 Night")
                .containsEntry("venue", "Riverside Stadium, North Pavilion")
                .containsEntry("category", "SPORTS")
                .containsEntry("total_seats", 96)
                .containsEntry("max_seats_per_user", 2)
                .containsEntry("status", "LIVE");

        assertThat(events.get(4))
                .containsEntry("slug", "futuremakers-tech-summit")
                .containsEntry("name", "Futuremakers Tech Summit")
                .containsEntry("category", "CONFERENCE")
                .containsEntry("total_seats", 80)
                .containsEntry("max_seats_per_user", 2)
                .containsEntry("status", "SCHEDULED");

        assertThat(events.get(5))
                .containsEntry("slug", "sunset-acoustic-sessions")
                .containsEntry("name", "Sunset Acoustic Sessions")
                .containsEntry("venue", "Skyline Terrace, Westside")
                .containsEntry("category", "CONCERT")
                .containsEntry("total_seats", 64)
                .containsEntry("max_seats_per_user", 2)
                .containsEntry("status", "LIVE");

        assertFixtureSeatCounts("public");

        Integer freeWorkshopSeats = jdbc.queryForObject(
                "SELECT COUNT(*) FROM seats WHERE event_id = '22222222-2222-2222-2222-222222222222' AND price_cents = 0",
                Integer.class
        );
        assertThat(freeWorkshopSeats).isEqualTo(60);

        // Truly fresh Flyway migration in an isolated schema verifies global counts without cross-test coupling.
        assertFreshIsolatedSchemaSeedsExactCatalog();

        for (Map<String, Object> ev : events) {
            String blob = String.join(" ",
                    String.valueOf(ev.get("slug")),
                    String.valueOf(ev.get("name")),
                    String.valueOf(ev.get("venue")),
                    String.valueOf(ev.get("organizer")),
                    String.valueOf(ev.get("description"))
            ).toLowerCase();
            for (String term : FORBIDDEN_TERMS) {
                assertThat(blob).doesNotContain(term);
            }
        }

        List<String> userNames = jdbc.queryForList("SELECT LOWER(display_name) FROM users", String.class);
        assertThat(userNames).contains("demo attendee", "rush organizer");
    }

    @Test
    void v6MigrationUpgradesLegacyFixtureRowsWithoutTouchingCustomEventsOrBookings() throws Exception {
        // Temporarily simulate legacy fixture text on known built-in UUIDs (created_by IS NULL)
        // using fictional slugs, plus a custom organizer event, an existing booking, and users.
        jdbc.update("""
                UPDATE events SET slug = 'legacy-workshop', name = 'Legacy Workshop Fixture',
                    venue = 'Legacy Hall', organizer = 'Legacy Group', description = 'Legacy copy'
                WHERE id = '22222222-2222-2222-2222-222222222222'
                """);
        jdbc.update("""
                UPDATE events SET slug = 'legacy-live-show', name = 'Legacy Live Show',
                    venue = 'Open Air Amphitheatre', organizer = 'Legacy Committee', description = 'Legacy copy'
                WHERE id = '33333333-3333-3333-3333-333333333333'
                """);

        // Simulate legacy display name on the deterministic demo attendee account plus a real user.
        jdbc.update("""
                UPDATE users SET display_name = 'Legacy Demo Name'
                WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' AND email = 'attendee@rush.local'
                """);
        UUID realUserId = UUID.randomUUID();
        String realUserEmail = "real-user-" + realUserId + "@example.test";
        jdbc.update("""
                INSERT INTO users (id, email, display_name, password_hash, role)
                VALUES (?, ?, 'Real Attendee', 'not-a-real-hash', 'USER')
                """, realUserId, realUserEmail);

        UUID customEventId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user, description, organizer, status, currency, created_by)
                VALUES (?, 'custom-local-show', 'Custom Local Show', 'Corner Venue', 'CONCERT', now() + interval '10 days', now() - interval '1 hour', 10, 2, 'Organizer-authored copy', 'Independent Host', 'LIVE', 'INR', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
                """, customEventId);

        UUID festivalId = UUID.fromString("33333333-3333-3333-3333-333333333333");
        UUID seatId = jdbc.queryForObject(
                "SELECT id FROM seats WHERE event_id = ? AND seat_code = 'A1'",
                UUID.class, festivalId);
        UUID reservationId = UUID.randomUUID();
        UUID holdToken = UUID.randomUUID();
        UUID paymentId = UUID.randomUUID();
        UUID ticketId = UUID.randomUUID();
        String ticketCode = "RUSH-TEST-" + ticketId.toString().substring(0, 8);
        String paymentRef = "pay_sim_test_" + paymentId.toString().substring(0, 8);

        jdbc.update("UPDATE seats SET status = 'BOOKED' WHERE id = ?", seatId);
        jdbc.update("""
                INSERT INTO reservations (id, event_id, seat_id, user_id, hold_token, status, price_cents, strategy, expires_at, confirmed_at)
                VALUES (?, ?, ?, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', ?, 'CONFIRMED', 199900, 'CONDITIONAL_CTE', now() + interval '5 minutes', now())
                """, reservationId, festivalId, seatId, holdToken);
        jdbc.update("""
                INSERT INTO payments (id, reservation_id, provider_payment_id, amount_cents, status)
                VALUES (?, ?, ?, 199900, 'SUCCEEDED')
                """, paymentId, reservationId, paymentRef);
        jdbc.update("""
                INSERT INTO tickets (id, ticket_code, reservation_id, event_id, seat_id, user_id, seat_code)
                VALUES (?, ?, ?, ?, ?, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'A1')
                """, ticketId, ticketCode, reservationId, festivalId, seatId);

        String v6Sql = new ClassPathResource("db/migration/V6__generic_demo_catalog.sql")
                .getContentAsString(StandardCharsets.UTF_8);
        try {
            jdbc.execute(v6Sql);

            Map<String, Object> workshop = jdbc.queryForMap(
                    "SELECT slug, name, venue, organizer FROM events WHERE id = '22222222-2222-2222-2222-222222222222'");
            assertThat(workshop)
                    .containsEntry("slug", "creative-design-workshop")
                    .containsEntry("name", "Creative Design Workshop")
                    .containsEntry("venue", "Northside Arts Studio")
                    .containsEntry("organizer", "Community Arts Studio");

            Map<String, Object> festival = jdbc.queryForMap(
                    "SELECT slug, name, organizer FROM events WHERE id = '33333333-3333-3333-3333-333333333333'");
            assertThat(festival)
                    .containsEntry("slug", "city-lights-live")
                    .containsEntry("name", "City Lights Live")
                    .containsEntry("organizer", "City Lights Presents");

            Map<String, Object> custom = jdbc.queryForMap(
                    "SELECT slug, name, organizer, description FROM events WHERE id = ?", customEventId);
            assertThat(custom)
                    .containsEntry("slug", "custom-local-show")
                    .containsEntry("name", "Custom Local Show")
                    .containsEntry("organizer", "Independent Host")
                    .containsEntry("description", "Organizer-authored copy");

            // Existing booking, seat, payment, and ticket remain intact
            assertThat(jdbc.queryForObject("SELECT status FROM seats WHERE id = ?", String.class, seatId))
                    .isEqualTo("BOOKED");
            assertThat(jdbc.queryForObject("SELECT status FROM reservations WHERE id = ?", String.class, reservationId))
                    .isEqualTo("CONFIRMED");
            assertThat(jdbc.queryForObject("SELECT provider_payment_id FROM payments WHERE id = ?", String.class, paymentId))
                    .isEqualTo(paymentRef);
            assertThat(jdbc.queryForObject("SELECT ticket_code FROM tickets WHERE id = ?", String.class, ticketId))
                    .isEqualTo(ticketCode);

            // Seeded demo attendee display name is updated; non-demo user is untouched
            assertThat(jdbc.queryForObject(
                    "SELECT display_name FROM users WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'", String.class))
                    .isEqualTo("Demo Attendee");
            assertThat(jdbc.queryForObject(
                    "SELECT display_name FROM users WHERE id = ?", String.class, realUserId))
                    .isEqualTo("Real Attendee");

            // Idempotent second execution
            jdbc.execute(v6Sql);
            assertThat(jdbc.queryForObject(
                    "SELECT slug FROM events WHERE id = '33333333-3333-3333-3333-333333333333'", String.class))
                    .isEqualTo("city-lights-live");
        } finally {
            jdbc.update("DELETE FROM tickets WHERE id = ?", ticketId);
            jdbc.update("DELETE FROM payments WHERE id = ?", paymentId);
            jdbc.update("DELETE FROM reservations WHERE id = ?", reservationId);
            jdbc.update("UPDATE seats SET status = 'AVAILABLE' WHERE id = ?", seatId);
            jdbc.update("DELETE FROM events WHERE id = ?", customEventId);
            jdbc.update("DELETE FROM users WHERE id = ?", realUserId);
            jdbc.update("""
                    UPDATE users SET display_name = 'Demo Attendee'
                    WHERE id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' AND email = 'attendee@rush.local'
                    """);
        }
    }

    @Test
    void catalogSeedAssertionsIgnoreUnrelatedCustomEventsAndSeats() {
        Integer baselinePublicSeats = jdbc.queryForObject("SELECT COUNT(*) FROM seats", Integer.class);
        assertThat(baselinePublicSeats).isNotNull();

        UUID unrelatedEventId = UUID.randomUUID();
        String unrelatedSlug = "unrelated-regression-" + unrelatedEventId.toString().substring(0, 8);
        try {
            // Replicate the exact pollution shape (1 custom event + 20 seats) in the shared public schema.
            jdbc.update("""
                    INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user, description, organizer, status, currency, created_by)
                    VALUES (?, ?, 'Unrelated Custom Event', 'Side Hall', 'CONCERT', now() + interval '15 days', now() - interval '1 hour', 20, 2, 'Regression fixture', 'QA Org', 'LIVE', 'INR', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')
                    """, unrelatedEventId, unrelatedSlug);
            jdbc.update("""
                    INSERT INTO seats (id, event_id, seat_code, section, row_label, seat_number, price_cents)
                    SELECT gen_random_uuid(), ?, chr(64 + r) || c, 'GENERAL', chr(64 + r), c, 100000
                    FROM generate_series(1, 4) AS r
                    CROSS JOIN generate_series(1, 5) AS c
                    """, unrelatedEventId);

            Integer pollutedPublicSeats = jdbc.queryForObject("SELECT COUNT(*) FROM seats", Integer.class);
            assertThat(pollutedPublicSeats).isEqualTo(baselinePublicSeats + 20);

            freshSchemaSeedsSixGenericEventsWithoutCollegeOrPersonalIdentifiers();
        } finally {
            jdbc.update("DELETE FROM events WHERE id = ?", unrelatedEventId);
        }
    }

    private void assertFreshIsolatedSchemaSeedsExactCatalog() {
        String schema = "fresh_catalog_" + UUID.randomUUID().toString().replace("-", "");
        try {
            Flyway.configure()
                    .dataSource(dataSource)
                    .schemas(schema)
                    .defaultSchema(schema)
                    .locations("classpath:db/migration")
                    .load()
                    .migrate();

            Integer freshEvents = jdbc.queryForObject("SELECT COUNT(*) FROM " + schema + ".events", Integer.class);
            Integer freshSeats = jdbc.queryForObject("SELECT COUNT(*) FROM " + schema + ".seats", Integer.class);
            assertThat(freshEvents).isEqualTo(6);
            assertThat(freshSeats).isEqualTo(EXPECTED_FIXTURE_SEAT_TOTAL);

            assertFixtureSeatCounts(schema);
        } finally {
            jdbc.execute("DROP SCHEMA IF EXISTS " + schema + " CASCADE");
        }
    }

    private void assertFixtureSeatCounts(String schema) {
        List<Map<String, Object>> rows = jdbc.queryForList("""
                SELECT event_id::text AS event_id, COUNT(*)::int AS seat_count
                FROM %s.seats
                WHERE event_id IN (
                    '11111111-1111-1111-1111-111111111111',
                    '22222222-2222-2222-2222-222222222222',
                    '33333333-3333-3333-3333-333333333333',
                    '44444444-4444-4444-4444-444444444444',
                    '55555555-5555-5555-5555-555555555555',
                    '66666666-6666-6666-6666-666666666666'
                )
                GROUP BY event_id
                ORDER BY event_id
                """.formatted(schema));

        Map<String, Integer> actualCounts = new LinkedHashMap<>();
        int sum = 0;
        for (Map<String, Object> row : rows) {
            String eventId = String.valueOf(row.get("event_id"));
            int count = ((Number) row.get("seat_count")).intValue();
            actualCounts.put(eventId, count);
            sum += count;
        }

        assertThat(actualCounts).containsExactlyInAnyOrderEntriesOf(EXPECTED_FIXTURE_SEAT_COUNTS);
        assertThat(sum).isEqualTo(EXPECTED_FIXTURE_SEAT_TOTAL);
    }
}
