package com.seapp.dto;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;

class ApiResponseTest {

    @Test
    @DisplayName("success: HTTP 200, status 'success'")
    void success_returns200() {
        ResponseEntity<ApiResponse<String>> response = ApiResponse.success("data");

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody().getStatus()).isEqualTo("success");
        assertThat(response.getBody().getData()).isEqualTo("data");
        assertThat(response.getBody().getErrorCode()).isNull();
        assertThat(response.getBody().getTimestamp()).isNotNull();
    }

    @Test
    @DisplayName("success voi message rieng")
    void successWithMessage() {
        ResponseEntity<ApiResponse<String>> response = ApiResponse.success("data", "Thong diep");

        assertThat(response.getBody().getMessage()).isEqualTo("Thong diep");
    }

    @Test
    @DisplayName("created: HTTP 201, status 'success'")
    void created_returns201() {
        ResponseEntity<ApiResponse<String>> response = ApiResponse.created("data");

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CREATED);
        assertThat(response.getBody().getStatus()).isEqualTo("success");
    }

    @Test
    @DisplayName("error: HTTP 400, status 'error', co errorCode")
    void error_returns400() {
        ResponseEntity<ApiResponse<String>> response = ApiResponse.error(HttpStatus.BAD_REQUEST, "Sai", "CODE");

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(response.getBody().getStatus()).isEqualTo("error");
        assertThat(response.getBody().getErrorCode()).isEqualTo("CODE");
        assertThat(response.getBody().getMessage()).isEqualTo("Sai");
    }

    @Test
    @DisplayName("error khong co errorCode thi dung ma HTTP lam errorCode")
    void error_defaultsErrorCodeToStatus() {
        ResponseEntity<ApiResponse<String>> response = ApiResponse.error(HttpStatus.NOT_FOUND, "Khong thay");

        assertThat(response.getBody().getErrorCode()).isEqualTo("404");
    }

    @Test
    @DisplayName("error co payload tra ve them du lieu loi")
    void errorWithPayload() {
        ResponseEntity<ApiResponse<String>> response = ApiResponse.error(HttpStatus.BAD_REQUEST, "Sai", "field", "CODE");

        assertThat(response.getBody().getData()).isEqualTo("field");
        assertThat(response.getBody().getErrorCode()).isEqualTo("CODE");
    }
}
