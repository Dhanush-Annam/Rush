package com.rush.unit;

import com.rush.config.SecretValidator;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class SecretValidatorUnitTest {

    private static final String S1 = "7a4e91c3d82b0f65a1e4c928374650fa8b2c1d9e0f3a4b5c6d7e8f9012a3b4c5";
    private static final String S2 = "f1e2d3c4b5a697887766554433221100fedcba9876543210abcdef1234567890";
    private static final String S3 = "9c3f8a1b2e4d6c7a8b9d0e1f2a3c4b5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b";

    @Test
    void rejectsTemplatePlaceholdersShortAndPredictableValuesWithoutLeakingSecret() {
        List<String> badValues = List.of(
                "",
                "   ",
                "too-short-secret",
                "REPLACE_WITH_OPENSSL_RAND_HEX_32",
                "REPLACE_WITH_UNIQUE_ADMISSION_HEX_64",
                "dev-only-change-me-to-a-32-byte-random-secret-key",
                "change-me-to-something-longer-than-32-chars!!",
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "abcd1234abcd1234abcd1234abcd1234",
                "0123456789abcdefghijklmnopqrstuvwxyz0123",
                "my-placeholder-secret-value-that-is-very-long-999"
        );

        for (String bad : badValues) {
            assertThatThrownBy(() -> SecretValidator.validateStrict("RUSH_TEST_SECRET", bad))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("RUSH_TEST_SECRET")
                    .satisfies(ex -> {
                        if (!bad.isBlank() && bad.length() >= 8) {
                            org.assertj.core.api.Assertions.assertThat(ex.getMessage()).doesNotContain(bad);
                        }
                    });
        }
    }

    @Test
    void acceptsDistinctHighEntropySecretsAndRejectsReuse() {
        assertThatCode(() -> {
            SecretValidator.validateStrict("RUSH_ADMISSION_SECRET", S1);
            SecretValidator.validateStrict("RUSH_SESSION_SECRET", S2);
            SecretValidator.validateStrict("RUSH_WEBHOOK_SECRET", S3);
            SecretValidator.validateDistinct(List.of(
                    Map.entry("RUSH_ADMISSION_SECRET", S1),
                    Map.entry("RUSH_SESSION_SECRET", S2),
                    Map.entry("RUSH_WEBHOOK_SECRET", S3)
            ));
        }).doesNotThrowAnyException();

        assertThatThrownBy(() -> SecretValidator.validateDistinct(List.of(
                Map.entry("RUSH_ADMISSION_SECRET", S1),
                Map.entry("RUSH_SESSION_SECRET", S1),
                Map.entry("RUSH_WEBHOOK_SECRET", S3)
        )))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("RUSH_ADMISSION_SECRET")
                .hasMessageContaining("RUSH_SESSION_SECRET")
                .hasMessageNotContaining(S1);
    }
}
