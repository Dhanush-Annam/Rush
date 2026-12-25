package com.rush.unit;

import com.rush.auth.PasswordHasher;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

class PasswordHasherUnitTest {

    @Test
    void hashAndVerifyWorkWithUniqueSalts() {
        String h1 = PasswordHasher.hash("CorrectHorseBatteryStaple!");
        String h2 = PasswordHasher.hash("CorrectHorseBatteryStaple!");

        assertThat(h1).isNotEqualTo(h2);
        assertThat(h1).startsWith("pbkdf2$120000$");
        assertThat(PasswordHasher.verify("CorrectHorseBatteryStaple!", h1)).isTrue();
        assertThat(PasswordHasher.verify("WrongPassword", h1)).isFalse();
    }

    @Test
    void verifyRejectsNullOrMalformedStoredHashesSafely() {
        assertThat(PasswordHasher.verify("secret", null)).isFalse();
        assertThat(PasswordHasher.verify(null, "pbkdf2$120000$aa$bb")).isFalse();
        assertThat(PasswordHasher.verify("secret", "plain-text-password")).isFalse();
        assertThat(PasswordHasher.verify("secret", "pbkdf2$notanumber$aa$bb")).isFalse();
    }
}
