package com.seapp.service;

import java.util.Locale;
import java.util.UUID;

import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.auth.AuthResponse;
import com.seapp.dto.auth.LoginRequest;
import com.seapp.dto.auth.RegisterRequest;
import com.seapp.dto.auth.UserDto;
import com.seapp.entity.User;
import com.seapp.exception.DuplicateEmailException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class AuthService {

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final JwtUtils jwtUtils;

    @Transactional
    public AuthResponse register(RegisterRequest request) {
        String email = normalize(request.email());
        if (userRepository.existsByEmail(email)) {
            throw new DuplicateEmailException(email);
        }
        User user = userRepository.save(User.builder()
                .email(email)
                .password(passwordEncoder.encode(request.password()))
                .displayName(request.displayName().trim())
                .build());
        return AuthResponse.of(jwtUtils.generateToken(user), UserDto.from(user));
    }

    @Transactional(readOnly = true)
    public AuthResponse login(LoginRequest request) {
        User user = userRepository.findByEmail(normalize(request.email()))
                .filter(User::isActive)
                .filter(u -> passwordEncoder.matches(request.password(), u.getPassword()))
                .orElseThrow(() -> new BadCredentialsException("Invalid credentials"));
        return AuthResponse.of(jwtUtils.generateToken(user), UserDto.from(user));
    }

    @Transactional(readOnly = true)
    public UserDto me(UUID userId) {
        return userRepository.findById(userId).map(UserDto::from)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy người dùng"));
    }

    private static String normalize(String email) {
        return email.trim().toLowerCase(Locale.ROOT);
    }
}
