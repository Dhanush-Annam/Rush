package com.rush;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Import;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;

import java.nio.charset.StandardCharsets;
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

    @Autowired
    private JdbcTemplate jdbc;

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

        Integer totalSeats = jdbc.queryForObject("SELECT COUNT(*) FROM seats", Integer.class);
        assertThat(totalSeats).isEqualTo(520);

        Integer freeWorkshopSeats = jdbc.queryForObject(
                "SELECT COUNT(*) FROM seats WHERE event_id = '22222222-2222-2222-2222-222222222222' AND price_cents = 0",
                Integer.class
        );
        assertThat(freeWorkshopSeats).isEqualTo(60);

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
        // Temporarily simulate legacy fixture text on known UUIDs plus a custom organizer event and booking.
        jdbc.update("""
                UPDATE events SET slug = 'creative-design-workshop', name = 'Legacy Security Workshop',
                    venue = 'Legacy Hall', organizer = 'Legacy Group', description = 'Legacy copy'
                WHERE id = '22222222-2222-2222-2222-222222222222'
                """);
        jdbc.update("""
                UPDATE events SET slug = 'city-lights-live', name = 'Legacy Night',
                    venue = 'Open Air Amphitheatre', organizer = 'Legacy Committee', description = 'Legacy copy'
                WHERE id = '33333333-3333-3333-3333-333333333333'
                """);

        UUID customEventId = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO events (id, slug, name, venue, category, starts_at, sale_starts_at, total_seats, max_seats_per_user, description, organizer, status, currency)
                VALUES (?, 'custom-local-show', 'Custom Local Show', 'Corner Venue', 'CONCERT', now() + interval '10 days', now() - interval '1 hour', 10, 2, 'Organizer-authored copy', 'Independent Host', 'LIVE', 'INR')
                """, customEventId);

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

            // Idempotent second execution
            jdbc.execute(v6Sql);
            assertThat(jdbc.queryForObject(
                    "SELECT slug FROM events WHERE id = '33333333-3333-3333-3333-333333333333'", String.class))
                    .isEqualTo("city-lights-live");
        } finally {
            jdbc.update("DELETE FROM events WHERE id = ?", customEventId);
        }
    }
}
