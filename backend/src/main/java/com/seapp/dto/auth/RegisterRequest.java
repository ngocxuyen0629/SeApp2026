package com.seapp.dto.auth;

import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public record RegisterRequest(
        @NotBlank(message = "Enter your email.") @Email(message = "Enter a valid email address.") @Size(max = 255) String email,
        @NotBlank(message = "Enter your password.") @Size(min = 6, max = 72, message = "Password must be 6 to 72 characters.") String password,
        @NotBlank(message = "Enter a display name.") @Size(max = 150) String displayName) {
}
