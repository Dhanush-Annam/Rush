package com.rush.config;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Validates cryptographic signing secrets without ever logging or echoing secret values.
 */
public final class SecretValidator {

    public static final int MIN_SECRET_LENGTH = 32;
    private static final int MIN_UNIQUE_CHARS = 10;
    private static final double MAX_SINGLE_CHAR_RATIO = 0.35;

    private static final List<String> FORBIDDEN_MARKERS = List.of(
            "dev-only-",
            "change-me",
            "changeme",
            "replace_with",
            "replace-with",
            "your_secret",
            "your-secret",
            "your_random",
            "placeholder",
            "example-secret",
            "example_secret",
            "insert_secret",
            "todo_secret",
            "default-secret",
            "dummy-secret"
    );

    private SecretValidator() {}

    public static boolean isPlaceholder(String secret) {
        if (secret == null || secret.isBlank()) {
            return true;
        }
        String lower = secret.trim().toLowerCase(Locale.ROOT);
        for (String marker : FORBIDDEN_MARKERS) {
            if (lower.contains(marker)) {
                return true;
            }
        }
        return false;
    }

    public static boolean isPredictable(String secret) {
        if (secret == null || secret.length() < MIN_SECRET_LENGTH) {
            return true;
        }
        String trimmed = secret.trim();
        if (trimmed.length() < MIN_SECRET_LENGTH) {
            return true;
        }

        Map<Character, Integer> freq = new HashMap<>();
        int maxCount = 0;
        for (int i = 0; i < trimmed.length(); i++) {
            char c = trimmed.charAt(i);
            int next = freq.merge(c, 1, Integer::sum);
            if (next > maxCount) {
                maxCount = next;
            }
        }
        if (freq.size() < MIN_UNIQUE_CHARS) {
            return true;
        }
        if (((double) maxCount / trimmed.length()) > MAX_SINGLE_CHAR_RATIO) {
            return true;
        }

        if (isRepeatedPattern(trimmed)) {
            return true;
        }
        return hasLongSequentialRun(trimmed, 12);
    }

    public static void validateStrict(String envName, String secret) {
        if (secret == null || secret.isBlank()) {
            throw new IllegalStateException(envName + " must be configured in strict/production mode");
        }
        if (secret.trim().length() < MIN_SECRET_LENGTH) {
            throw new IllegalStateException(envName + " must be at least " + MIN_SECRET_LENGTH + " characters");
        }
        if (isPlaceholder(secret)) {
            throw new IllegalStateException("Refusing to start with placeholder/dev value for " + envName + " in strict/production mode");
        }
        if (isPredictable(secret)) {
            throw new IllegalStateException("Refusing to start with low-entropy or predictable value for " + envName + " in strict/production mode");
        }
    }

    public static void validateDistinct(List<Map.Entry<String, String>> namedSecrets) {
        for (int i = 0; i < namedSecrets.size(); i++) {
            Map.Entry<String, String> left = namedSecrets.get(i);
            if (left.getValue() == null || left.getValue().isBlank()) {
                continue;
            }
            byte[] leftBytes = left.getValue().trim().getBytes(StandardCharsets.UTF_8);
            for (int j = i + 1; j < namedSecrets.size(); j++) {
                Map.Entry<String, String> right = namedSecrets.get(j);
                if (right.getValue() == null || right.getValue().isBlank()) {
                    continue;
                }
                byte[] rightBytes = right.getValue().trim().getBytes(StandardCharsets.UTF_8);
                if (MessageDigest.isEqual(leftBytes, rightBytes)) {
                    throw new IllegalStateException(
                            left.getKey() + " and " + right.getKey() + " must be distinct cryptographic secrets in strict/production mode"
                    );
                }
            }
        }
    }

    private static boolean isRepeatedPattern(String value) {
        int n = value.length();
        // Exact repeat of a substring of length 1..n/2 (e.g. "abcdabcd..." or duplicated half).
        for (int period = 1; period <= n / 2; period++) {
            if (n % period != 0) {
                continue;
            }
            boolean allMatch = true;
            for (int i = period; i < n; i++) {
                if (value.charAt(i) != value.charAt(i % period)) {
                    allMatch = false;
                    break;
                }
            }
            if (allMatch) {
                return true;
            }
        }
        return false;
    }

    private static boolean hasLongSequentialRun(String value, int threshold) {
        int asc = 1;
        int desc = 1;
        for (int i = 1; i < value.length(); i++) {
            int diff = value.charAt(i) - value.charAt(i - 1);
            if (diff == 1) {
                asc++;
                desc = 1;
            } else if (diff == -1) {
                desc++;
                asc = 1;
            } else {
                asc = 1;
                desc = 1;
            }
            if (asc >= threshold || desc >= threshold) {
                return true;
            }
        }
        return false;
    }
}
