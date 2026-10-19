package com.seapp.dto.auth;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public record RegisterRequest(
        @NotBlank(message = "Vui lòng nhập email") @Email(message = "Email không hợp lệ") @Size(max = 255) String email,
        @NotBlank(message = "Vui lòng nhập mật khẩu") @Size(min = 6, max = 72, message = "Mật khẩu từ 6 đến 72 ký tự") String password,
        @NotBlank(message = "Vui lòng nhập tên hiển thị") @Size(max = 150) String displayName) {
}
