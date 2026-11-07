package com.seapp.service;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Locale;
import java.util.UUID;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.auth.AuthResponse;
import com.seapp.dto.auth.LoginRequest;
import com.seapp.dto.auth.LogoutRequest;
import com.seapp.dto.auth.RefreshTokenRequest;
import com.seapp.dto.auth.RegisterRequest;
import com.seapp.dto.auth.UserDto;
import com.seapp.entity.RefreshToken;
import com.seapp.entity.User;
import com.seapp.exception.DuplicateEmailException;
import com.seapp.exception.InvalidTokenException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.RefreshTokenRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class AuthService {

    private final UserRepository userRepository;
    private final RefreshTokenRepository refreshTokenRepository;
    private final PasswordEncoder passwordEncoder;
    private final JwtUtils jwtUtils;

    @Value("${seapp.security.refresh-token-expiration-days:7}")
    private long refreshTokenExpirationDays;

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

        RefreshToken refreshToken = createRefreshToken(user);
        return AuthResponse.of(jwtUtils.generateToken(user), refreshToken.getToken(), UserDto.from(user));
    }

    @Transactional
    public AuthResponse login(LoginRequest request) {
        User user = userRepository.findByEmail(normalize(request.email()))
                .filter(User::isActive)
                .filter(u -> passwordEncoder.matches(request.password(), u.getPassword()))
                .orElseThrow(() -> new BadCredentialsException("Invalid credentials"));

        RefreshToken refreshToken = createRefreshToken(user);
        return AuthResponse.of(jwtUtils.generateToken(user), refreshToken.getToken(), UserDto.from(user));
    }

    @Transactional
    public AuthResponse refreshToken(RefreshTokenRequest request) {
        String requestToken = request.refreshToken().trim();
        RefreshToken storedToken = refreshTokenRepository.findByToken(requestToken)
                .orElseThrow(() -> new InvalidTokenException("Refresh token không tồn tại", "INVALID_REFRESH_TOKEN"));

        User user = storedToken.getUser();

        // Phát hiện tái sử dụng token đã thu hồi (nguy cơ bị đánh cắp token)
        if (storedToken.isRevoked()) {
            refreshTokenRepository.revokeAllByUserId(user.getId(), Instant.now());
            throw new InvalidTokenException(
                    "Phát hiện refresh token đã bị thu hồi. Toàn bộ phiên đăng nhập đã bị vô hiệu hoá vì lý do an toàn. Vui lòng đăng nhập lại.",
                    "TOKEN_REUSE_DETECTED"
            );
        }

        // Kiểm tra hết hạn
        if (storedToken.isExpired()) {
            storedToken.setRevokedAt(Instant.now());
            refreshTokenRepository.save(storedToken);
            throw new InvalidTokenException("Refresh token đã hết hạn", "TOKEN_EXPIRED");
        }

        // Kiểm tra user còn active không
        if (!user.isActive()) {
            storedToken.setRevokedAt(Instant.now());
            refreshTokenRepository.save(storedToken);
            throw new BadCredentialsException("Tài khoản đã bị khoá hoặc vô hiệu hoá");
        }

        // Token Rotation: Thu hồi token cũ và sinh cặp token mới
        storedToken.setRevokedAt(Instant.now());
        refreshTokenRepository.save(storedToken);

        RefreshToken newRefreshToken = createRefreshToken(user);
        String newAccessToken = jwtUtils.generateToken(user);

        return AuthResponse.of(newAccessToken, newRefreshToken.getToken(), UserDto.from(user));
    }

    @Transactional
    public void logout(LogoutRequest request) {
        if (request == null || request.refreshToken() == null || request.refreshToken().isBlank()) {
            return;
        }
        refreshTokenRepository.findByToken(request.refreshToken().trim()).ifPresent(token -> {
            if (!token.isRevoked()) {
                token.setRevokedAt(Instant.now());
                refreshTokenRepository.save(token);
            }
        });
    }

    @Transactional(readOnly = true)
    public UserDto me(UUID userId) {
        return userRepository.findById(userId).map(UserDto::from)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy người dùng"));
    }

    private RefreshToken createRefreshToken(User user) {
        RefreshToken refreshToken = RefreshToken.builder()
                .user(user)
                .token(UUID.randomUUID().toString())
                .expiresAt(Instant.now().plus(refreshTokenExpirationDays, ChronoUnit.DAYS))
                .build();
        return refreshTokenRepository.save(refreshToken);
    }

    private static String normalize(String email) {
        return email.trim().toLowerCase(Locale.ROOT);
    }
}
