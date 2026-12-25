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
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.context.request.async.AsyncRequestNotUsableException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;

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

        ProblemDetail unexpected = handler.handleUnexpected(new RuntimeException("SELECT password FROM users"), new MockHttpServletResponse());
        assertThat(unexpected.getStatus()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR.value());
        assertThat(unexpected.getDetail()).doesNotContain("SELECT password");
        assertThat(unexpected.getDetail()).contains("req-12345");

        ProblemDetail integrity = handler.handleDataIntegrity(new DataIntegrityViolationException("dup key"));
        assertThat(integrity.getStatus()).isEqualTo(HttpStatus.CONFLICT.value());
        assertThat(integrity.getProperties()).containsEntry("code", "CONFLICT");
    }

    @Test
    void handlesSseClientDisconnectAndEventStreamContentTypeSilently() {
        MockHttpServletRequest req = new MockHttpServletRequest("GET", "/api/events/123/stream");
        assertThatCode(() -> handler.handleClientDisconnect(new AsyncRequestNotUsableException("Broken pipe"), req))
                .doesNotThrowAnyException();

        MockHttpServletResponse sseRes = new MockHttpServletResponse();
        sseRes.setContentType("text/event-stream");
        assertThat(handler.handleUnexpected(new RuntimeException("stream closed"), sseRes)).isNull();
    }
}
