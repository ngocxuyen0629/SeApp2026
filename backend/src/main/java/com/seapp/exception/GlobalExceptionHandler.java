package com.seapp.exception;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.validation.FieldError;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import com.seapp.dto.ApiResponse;

import java.util.HashMap;
import java.util.Map;

@RestControllerAdvice
public class GlobalExceptionHandler {

    @ExceptionHandler(MaxUploadSizeExceededException.class)
    public ResponseEntity<ApiResponse<Object>> handleOversizeUpload(MaxUploadSizeExceededException ex) {
        return ApiResponse.error(HttpStatus.CONTENT_TOO_LARGE, "Tệp PDF vượt quá giới hạn 20 MiB.", "INVALID_REQUEST");
    }

    // 1. Bắt lỗi không tìm thấy tài nguyên (404 Not Found)
    @ExceptionHandler(ResourceNotFoundException.class)
    public ResponseEntity<ApiResponse<Object>> handleResourceNotFound(ResourceNotFoundException ex) {
        return ApiResponse.error(HttpStatus.NOT_FOUND, ex.getMessage(), "NOT_FOUND");
    }

    // 1-ext. Bắt lỗi nghiệp vụ ApiException
    @ExceptionHandler(ApiException.class)
    public ResponseEntity<ApiResponse<Object>> handleApiException(ApiException ex) {
        return ApiResponse.error(ex.getStatus(), ex.getMessage(), ex.getErrorCode().name());
    }

    // 1a. Email đã tồn tại (409 Conflict)
    @ExceptionHandler(DuplicateEmailException.class)
    public ResponseEntity<ApiResponse<Object>> handleDuplicateEmail(DuplicateEmailException ex) {
        return ApiResponse.error(HttpStatus.CONFLICT, ex.getMessage(), "EMAIL_TAKEN");
    }

    // 1b. AI service không phản hồi / trả lỗi (502 Bad Gateway)
    @ExceptionHandler(AiServiceException.class)
    public ResponseEntity<ApiResponse<Object>> handleAiService(AiServiceException ex) {
        return ApiResponse.error(HttpStatus.BAD_GATEWAY, ex.getMessage(), "AI_SERVICE_ERROR");
    }

    // 1c. Đường dẫn không tồn tại (404 Not Found)
    @ExceptionHandler(NoResourceFoundException.class)
    public ResponseEntity<ApiResponse<Object>> handleNoResource(NoResourceFoundException ex) {
        return ApiResponse.error(HttpStatus.NOT_FOUND, "Không tìm thấy đường dẫn: /" + ex.getResourcePath(), "NOT_FOUND");
    }

    // 1d. Phương thức HTTP không được hỗ trợ trên đường dẫn này (405 Method Not Allowed)
    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<ApiResponse<Object>> handleMethodNotSupported(HttpRequestMethodNotSupportedException ex) {
        return ApiResponse.error(HttpStatus.METHOD_NOT_ALLOWED,
                "Phương thức " + ex.getMethod() + " không được hỗ trợ cho đường dẫn này", "METHOD_NOT_ALLOWED");
    }

    // 2. Bắt lỗi Validate dữ liệu đầu vào @Valid (400 Bad Request)
    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<ApiResponse<Map<String, String>>> handleValidationException(
            MethodArgumentNotValidException ex) {
        Map<String, String> errors = new HashMap<>();
        for (FieldError error : ex.getBindingResult().getFieldErrors()) {
            errors.put(error.getField(), error.getDefaultMessage());
        }
        return ApiResponse.error(HttpStatus.BAD_REQUEST, "Dữ liệu không hợp lệ", errors, "VALIDATION_FAILED");
    }

    // 2b. Tham số sai kiểu (vd. UUID không hợp lệ) hoặc body JSON sai định dạng (400 Bad Request)
    @ExceptionHandler(MethodArgumentTypeMismatchException.class)
    public ResponseEntity<ApiResponse<Object>> handleTypeMismatch(MethodArgumentTypeMismatchException ex) {
        return ApiResponse.error(HttpStatus.BAD_REQUEST, "Tham số '" + ex.getName() + "' không hợp lệ", "BAD_REQUEST");
    }

    @ExceptionHandler(HttpMessageNotReadableException.class)
    public ResponseEntity<ApiResponse<Object>> handleUnreadableBody(HttpMessageNotReadableException ex) {
        return ApiResponse.error(HttpStatus.BAD_REQUEST, "Nội dung request không hợp lệ", "BAD_REQUEST");
    }

    // 3. Bắt lỗi sai thông tin đăng nhập (401 Unauthorized)
    @ExceptionHandler(BadCredentialsException.class)
    public ResponseEntity<ApiResponse<Object>> handleBadCredentials(BadCredentialsException ex) {
        return ApiResponse.error(HttpStatus.UNAUTHORIZED, "Tài khoản hoặc mật khẩu không chính xác", "UNAUTHORIZED");
    }

    @ExceptionHandler(InvalidTokenException.class)
    public ResponseEntity<ApiResponse<Object>> handleInvalidToken(InvalidTokenException ex) {
        return ApiResponse.error(HttpStatus.UNAUTHORIZED, ex.getMessage(), ex.getErrorCode());
    }

    // 4. Bắt lỗi không có quyền truy cập API (403 Forbidden)
    @ExceptionHandler(AccessDeniedException.class)
    public ResponseEntity<ApiResponse<Object>> handleAccessDenied(AccessDeniedException ex) {
        return ApiResponse.error(HttpStatus.FORBIDDEN, "Bạn không có quyền thực hiện hành động này", "FORBIDDEN");
    }

    // 5. Bắt các lỗi nghiệp vụ logic khác (400 Bad Request)
    @ExceptionHandler(IllegalArgumentException.class)
    public ResponseEntity<ApiResponse<Object>> handleIllegalArgument(IllegalArgumentException ex) {
        return ApiResponse.error(HttpStatus.BAD_REQUEST, ex.getMessage(), "BAD_REQUEST");
    }

    @ExceptionHandler(IllegalStateException.class)
    public ResponseEntity<ApiResponse<Object>> handleIllegalState(IllegalStateException ex) {
        return ApiResponse.error(HttpStatus.BAD_REQUEST, ex.getMessage(), "BAD_REQUEST");
    }

    // 6. Bắt tất cả các lỗi ngoại lệ chưa lường trước (500 Internal Server Error)
    @ExceptionHandler(Exception.class)
    public ResponseEntity<ApiResponse<Object>> handleGeneralException(Exception ex) {
        ex.printStackTrace(); // In ra console để debug
        return ApiResponse.error(HttpStatus.INTERNAL_SERVER_ERROR, "Đã xảy ra lỗi hệ thống: " + ex.getMessage(),
                "INTERNAL_SERVER_ERROR");
    }
}
