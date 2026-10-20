package com.seapp.dto.auth;

public record AuthResponse(String accessToken, String refreshToken, String tokenType, UserDto user) {

    public static AuthResponse of(String accessToken, String refreshToken, UserDto user) {
        return new AuthResponse(accessToken, refreshToken, "Bearer", user);
    }

    public static AuthResponse of(String accessToken, UserDto user) {
        return new AuthResponse(accessToken, null, "Bearer", user);
    }
}
