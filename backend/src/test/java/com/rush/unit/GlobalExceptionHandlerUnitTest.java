package com.rush.unit;

import com.rush.common.ApiException;
import com.rush.common.GlobalExceptionHandler;
import com.rush.common.RequestCorrelationFilter;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;

import static org.assertj.core.api.Assertions.assertThat;

class GlobalExceptionHandlerUnitTest {

    private final GlobalExceptionHandler handler = new GlobalExceptionHandler();

    @AfterEach
    void clearMdc() {
        MDC.clear();
    }

    @Test
    void attachesRequestIdAndSanitizesUnexpectedExceptions() {
        MDC.put(RequestCorrelationFilter.MDC_KEY, "req-12345");

        ProblemDetail apiProblem = handler.handleApiException(ApiException.conflict("SEAT_UNAVAILABLE", "Seat taken"));
        assertThat(apiProblem.getStatus()).isEqualTo(HttpStatus.CONFLICT.value());
        assertThat(apiProblem.getProperties()).containsEntry("code", "SEAT_UNAVAILABLE");
        assertThat(apiProblem.getProperties()).containsEntry("requestId", "req-12345");

        ProblemDetail unexpected = handler.handleUnexpected(new RuntimeException("SELECT password FROM users"));
        assertThat(unexpected.getStatus()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR.value());
        assertThat(unexpected.getDetail()).doesNotContain("SELECT password");
        assertThat(unexpected.getDetail()).contains("req-12345");

        ProblemDetail integrity = handler.handleDataIntegrity(new DataIntegrityViolationException("dup key"));
        assertThat(integrity.getStatus()).isEqualTo(HttpStatus.CONFLICT.value());
        assertThat(integrity.getProperties()).containsEntry("code", "CONFLICT");
    }
}
