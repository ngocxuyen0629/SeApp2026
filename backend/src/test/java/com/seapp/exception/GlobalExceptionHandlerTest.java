package com.seapp.exception;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.validation.FieldError;

import com.seapp.dto.ApiResponse;

class GlobalExceptionHandlerTest {

    private final GlobalExceptionHandler handler = new GlobalExceptionHandler();

    /** Chỉ dùng để tạo MethodParameter hợp lệ cho MethodArgumentNotValidException. */
    @SuppressWarnings("unused")
    private void dummy(@org.springframework.web.bind.annotation.RequestBody String body) {
    }

    private org.springframework.core.MethodParameter dummyParameter() {
        try {
            return new org.springframework.core.MethodParameter(
                    GlobalExceptionHandlerTest.class.getDeclaredMethod("dummy", String.class), 0);
        } catch (NoSuchMethodException ex) {
            throw new IllegalStateException(ex);
        }
    }

    @Test
    @DisplayName("ResourceNotFound -> 404 NOT_FOUND")
    void resourceNotFound() {
        ResponseEntity<ApiResponse<Object>> response = handler
                .handleResourceNotFound(new ResourceNotFoundException("Không tìm thấy"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(response.getBody().getStatus()).isEqualTo("error");
        assertThat(response.getBody().getErrorCode()).isEqualTo("NOT_FOUND");
        assertThat(response.getBody().getMessage()).contains("Không tìm thấy");
    }

    @Test
    @DisplayName("DuplicateEmail -> 409 EMAIL_TAKEN")
    void duplicateEmail() {
        ResponseEntity<ApiResponse<Object>> response = handler.handleDuplicateEmail(new DuplicateEmailException("a@b.c"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(response.getBody().getErrorCode()).isEqualTo("EMAIL_TAKEN");
    }

    @Test
    @DisplayName("AiServiceException -> 502 AI_SERVICE_ERROR")
    void aiServiceError() {
        ResponseEntity<ApiResponse<Object>> response = handler.handleAiService(new AiServiceException("lỗi AI", null));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_GATEWAY);
        assertThat(response.getBody().getErrorCode()).isEqualTo("AI_SERVICE_ERROR");
    }

    @Test
    @DisplayName("MethodArgumentNotValid -> 400 kèm danh sach loi theo truong")
    void validationError() {
        var bindingResult = new org.springframework.validation.BeanPropertyBindingResult(new Object(), "request");
        bindingResult.addError(new FieldError("request", "email", "Email không hợp lệ"));
        var ex = new org.springframework.web.bind.MethodArgumentNotValidException(dummyParameter(), bindingResult);

        ResponseEntity<ApiResponse<Map<String, String>>> response = handler.handleValidationException(ex);

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().getErrorCode()).isEqualTo("VALIDATION_FAILED");
        assertThat(response.getBody().getData()).containsEntry("email", "Email không hợp lệ");
    }

    @Test
    @DisplayName("MethodArgumentTypeMismatch -> 400 BAD_REQUEST")
    void typeMismatch() {
        ResponseEntity<ApiResponse<Object>> response = handler.handleTypeMismatch(
                new org.springframework.web.method.annotation.MethodArgumentTypeMismatchException("abc", UUID.class,
                        "projectId", dummyParameter(), new IllegalArgumentException()));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().getErrorCode()).isEqualTo("BAD_REQUEST");
        assertThat(response.getBody().getMessage()).contains("projectId");
    }

    @Test
    @DisplayName("HttpMessageNotReadable -> 400 BAD_REQUEST")
    void unreadableBody() {
        ResponseEntity<ApiResponse<Object>> response = handler
                .handleUnreadableBody(new org.springframework.http.converter.HttpMessageNotReadableException("x", null));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().getErrorCode()).isEqualTo("BAD_REQUEST");
    }

    @Test
    @DisplayName("BadCredentials -> 401 UNAUTHORIZED")
    void badCredentials() {
        ResponseEntity<ApiResponse<Object>> response = handler
                .handleBadCredentials(new BadCredentialsException("sai"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(response.getBody().getErrorCode()).isEqualTo("UNAUTHORIZED");
    }

    @Test
    @DisplayName("AccessDenied -> 403 FORBIDDEN")
    void accessDenied() {
        ResponseEntity<ApiResponse<Object>> response = handler
                .handleAccessDenied(new AccessDeniedException("khong du quyen"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.FORBIDDEN);
        assertThat(response.getBody().getErrorCode()).isEqualTo("FORBIDDEN");
    }

    @Test
    @DisplayName("IllegalArgument -> 400 BAD_REQUEST")
    void illegalArgument() {
        ResponseEntity<ApiResponse<Object>> response = handler.handleIllegalArgument(new IllegalArgumentException("sai"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().getMessage()).isEqualTo("sai");
    }

    @Test
    @DisplayName("Loi bat ky -> 500 INTERNAL_SERVER_ERROR")
    void generalException() {
        ResponseEntity<ApiResponse<Object>> response = handler.handleGeneralException(new RuntimeException("hong mong doi"));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
        assertThat(response.getBody().getErrorCode()).isEqualTo("INTERNAL_SERVER_ERROR");
        assertThat(response.getBody().getMessage()).contains("hong mong doi");
    }
}
