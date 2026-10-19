package com.seapp.dto;

public record LoginResponse(
        String token,
        String email,
        String role
) {}