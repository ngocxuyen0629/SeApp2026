package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.*;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Optional;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.util.ReflectionTestUtils;

import com.seapp.dto.auth.AuthResponse;
import com.seapp.dto.auth.LoginRequest;
import com.seapp.dto.auth.LogoutRequest;
import com.seapp.dto.auth.RefreshTokenRequest;
import com.seapp.dto.auth.RegisterRequest;
import com.seapp.entity.RefreshToken;
import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.exception.DuplicateEmailException;
import com.seapp.exception.InvalidTokenException;
import com.seapp.repository.RefreshTokenRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

@ExtendWith(MockitoExtension.class)
class AuthServiceTest {

    @Mock
    private UserRepository userRepository;

    @Mock
    private RefreshTokenRepository refreshTokenRepository;

    @Mock
    private PasswordEncoder passwordEncoder;

    @Mock
    private JwtUtils jwtUtils;

    @InjectMocks
    private AuthService authService;

    private User sampleUser;

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(authService, "refreshTokenExpirationDays", 7L);

        sampleUser = User.builder()
                .id(UUID.randomUUID())
                .email("test@example.com")
                .password("encodedPassword")
                .displayName("Test User")
                .role(UserRole.USER)
                .isActive(true)
                .build();
    }

    @Test
    @DisplayName("register: Đăng ký thành công trả về cả accessToken và refreshToken")
    void register_success() {
        RegisterRequest request = new RegisterRequest("test@example.com", "password123", "Test User");

        when(userRepository.existsByEmail("test@example.com")).thenReturn(false);
        when(passwordEncoder.encode("password123")).thenReturn("encodedPassword");
        when(userRepository.save(any(User.class))).thenReturn(sampleUser);
        when(jwtUtils.generateToken(sampleUser)).thenReturn("jwt.access.token");
        when(refreshTokenRepository.save(any(RefreshToken.class))).thenAnswer(i -> i.getArgument(0));

        AuthResponse response = authService.register(request);

        assertThat(response.accessToken()).isEqualTo("jwt.access.token");
        assertThat(response.refreshToken()).isNotBlank();
        assertThat(response.user().email()).isEqualTo("test@example.com");

        verify(refreshTokenRepository).save(any(RefreshToken.class));
    }

    @Test
    @DisplayName("register: Trùng email ném DuplicateEmailException")
    void register_duplicateEmail() {
        RegisterRequest request = new RegisterRequest("test@example.com", "password123", "Test User");
        when(userRepository.existsByEmail("test@example.com")).thenReturn(true);

        assertThatThrownBy(() -> authService.register(request))
                .isInstanceOf(DuplicateEmailException.class);
    }

    @Test
    @DisplayName("login: Đăng nhập thành công trả về cả accessToken và refreshToken")
    void login_success() {
        LoginRequest request = new LoginRequest("test@example.com", "password123");

        when(userRepository.findByEmail("test@example.com")).thenReturn(Optional.of(sampleUser));
        when(passwordEncoder.matches("password123", "encodedPassword")).thenReturn(true);
        when(jwtUtils.generateToken(sampleUser)).thenReturn("jwt.access.token");
        when(refreshTokenRepository.save(any(RefreshToken.class))).thenAnswer(i -> i.getArgument(0));

        AuthResponse response = authService.login(request);

        assertThat(response.accessToken()).isEqualTo("jwt.access.token");
        assertThat(response.refreshToken()).isNotBlank();
        verify(refreshTokenRepository).save(any(RefreshToken.class));
    }

    @Test
    @DisplayName("login: Sai mật khẩu ném BadCredentialsException")
    void login_wrongPassword() {
        LoginRequest request = new LoginRequest("test@example.com", "wrong");

        when(userRepository.findByEmail("test@example.com")).thenReturn(Optional.of(sampleUser));
        when(passwordEncoder.matches("wrong", "encodedPassword")).thenReturn(false);

        assertThatThrownBy(() -> authService.login(request))
                .isInstanceOf(BadCredentialsException.class);
    }

    @Test
    @DisplayName("refreshToken: Xoay vòng token thành công (thu hồi token cũ, sinh token mới)")
    void refreshToken_success_rotation() {
        String oldTokenStr = "old-refresh-token";
        RefreshToken storedToken = RefreshToken.builder()
                .id(UUID.randomUUID())
                .token(oldTokenStr)
                .user(sampleUser)
                .expiresAt(Instant.now().plus(7, ChronoUnit.DAYS))
                .revokedAt(null)
                .build();

        when(refreshTokenRepository.findByToken(oldTokenStr)).thenReturn(Optional.of(storedToken));
        when(refreshTokenRepository.save(any(RefreshToken.class))).thenAnswer(i -> i.getArgument(0));
        when(jwtUtils.generateToken(sampleUser)).thenReturn("new.access.token");

        AuthResponse response = authService.refreshToken(new RefreshTokenRequest(oldTokenStr));

        // Token cũ phải được revoke
        assertThat(storedToken.isRevoked()).isTrue();
        // Phải trả về access token mới và refresh token mới
        assertThat(response.accessToken()).isEqualTo("new.access.token");
        assertThat(response.refreshToken()).isNotEqualTo(oldTokenStr);

        // Lưu 2 lần: 1 lần cập nhật token cũ bị revoke, 1 lần lưu token mới
        verify(refreshTokenRepository, times(2)).save(any(RefreshToken.class));
    }

    @Test
    @DisplayName("refreshToken: Phát hiện token reuse khi dùng token đã bị revoke -> thu hồi toàn bộ token của user")
    void refreshToken_reuseDetected() {
        String reusedTokenStr = "compromised-token";
        RefreshToken storedToken = RefreshToken.builder()
                .id(UUID.randomUUID())
                .token(reusedTokenStr)
                .user(sampleUser)
                .expiresAt(Instant.now().plus(7, ChronoUnit.DAYS))
                .revokedAt(Instant.now().minus(1, ChronoUnit.HOURS)) // Đã bị thu hồi trước đó
                .build();

        when(refreshTokenRepository.findByToken(reusedTokenStr)).thenReturn(Optional.of(storedToken));

        assertThatThrownBy(() -> authService.refreshToken(new RefreshTokenRequest(reusedTokenStr)))
                .isInstanceOf(InvalidTokenException.class)
                .satisfies(e -> assertThat(((InvalidTokenException) e).getErrorCode()).isEqualTo("TOKEN_REUSE_DETECTED"));

        verify(refreshTokenRepository).revokeAllByUserId(eq(sampleUser.getId()), any(Instant.class));
    }

    @Test
    @DisplayName("refreshToken: Token hết hạn ném InvalidTokenException (TOKEN_EXPIRED)")
    void refreshToken_expired() {
        String expiredTokenStr = "expired-token";
        RefreshToken storedToken = RefreshToken.builder()
                .id(UUID.randomUUID())
                .token(expiredTokenStr)
                .user(sampleUser)
                .expiresAt(Instant.now().minus(1, ChronoUnit.HOURS)) // Đã hết hạn
                .revokedAt(null)
                .build();

        when(refreshTokenRepository.findByToken(expiredTokenStr)).thenReturn(Optional.of(storedToken));

        assertThatThrownBy(() -> authService.refreshToken(new RefreshTokenRequest(expiredTokenStr)))
                .isInstanceOf(InvalidTokenException.class)
                .satisfies(e -> assertThat(((InvalidTokenException) e).getErrorCode()).isEqualTo("TOKEN_EXPIRED"));

        // Phải đánh dấu revoke cho token đã hết hạn
        assertThat(storedToken.isRevoked()).isTrue();
        verify(refreshTokenRepository).save(storedToken);
    }

    @Test
    @DisplayName("refreshToken: Token không tồn tại ném InvalidTokenException (INVALID_REFRESH_TOKEN)")
    void refreshToken_notFound() {
        when(refreshTokenRepository.findByToken("not-found")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> authService.refreshToken(new RefreshTokenRequest("not-found")))
                .isInstanceOf(InvalidTokenException.class)
                .satisfies(e -> assertThat(((InvalidTokenException) e).getErrorCode()).isEqualTo("INVALID_REFRESH_TOKEN"));
    }

    @Test
    @DisplayName("logout: Thu hồi refresh token thành công")
    void logout_success() {
        String tokenStr = "active-token";
        RefreshToken storedToken = RefreshToken.builder()
                .id(UUID.randomUUID())
                .token(tokenStr)
                .user(sampleUser)
                .expiresAt(Instant.now().plus(7, ChronoUnit.DAYS))
                .revokedAt(null)
                .build();

        when(refreshTokenRepository.findByToken(tokenStr)).thenReturn(Optional.of(storedToken));

        authService.logout(new LogoutRequest(tokenStr));

        assertThat(storedToken.isRevoked()).isTrue();
        verify(refreshTokenRepository).save(storedToken);
    }
}
