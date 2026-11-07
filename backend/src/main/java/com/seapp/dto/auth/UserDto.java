package com.seapp.dto.auth;

import java.util.UUID;

import com.seapp.entity.User;

public record UserDto(UUID id, String email, String displayName, String role) {

    public static UserDto from(User user) {
        return new UserDto(user.getId(), user.getEmail(), user.getDisplayName(), user.getRole().name());
    }
}
