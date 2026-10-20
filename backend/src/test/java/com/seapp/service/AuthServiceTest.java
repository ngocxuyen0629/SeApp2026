package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.auth.AuthResponse;
import com.seapp.dto.auth.LoginRequest;
import com.seapp.dto.auth.RegisterRequest;
import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.exception.DuplicateEmailException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.UserRepository;

@SpringBootTest
@Transactional
class AuthServiceTest {

    @Autowired
    private AuthService authService;

    @Autowired
    private UserRepository userRepository;

    private String email;

    @BeforeEach
    void setUp() {
        email = "user-" + UUID.randomUUID() + "@seapp.dev";
    }

    @Test
    @DisplayName("register: tạo tài khoản mới, mật khẩu được băm, trả về token")
    void register_createsUser() {
        AuthResponse response = authService.register(new RegisterRequest(email, "secret123", "Nguyễn Văn A"));

        assertThat(response.tokenType()).isEqualTo("Bearer");
        assertThat(response.accessToken()).isNotBlank();
        assertThat(response.user().email()).isEqualTo(email);
        assertThat(response.user().displayName()).isEqualTo("Nguyễn Văn A");
        assertThat(response.user().role()).isEqualTo(UserRole.USER.name());

        User saved = userRepository.findByEmail(email).orElseThrow();
        assertThat(saved.getPassword()).isNotEqualTo("secret123");
        assertThat(saved.isActive()).isTrue();
        assertThat(saved.isEmailVerified()).isFalse();
    }

    @Test
    @DisplayName("register: email đã tồn tại thì báo lỗi 409")
    void register_rejectsDuplicateEmail() {
        authService.register(new RegisterRequest(email, "secret123", "Nguyễn Văn A"));

        assertThatThrownBy(() -> authService.register(new RegisterRequest(email, "secret123", "Trùng")))
                .isInstanceOf(DuplicateEmailException.class);
    }

    @Test
    @DisplayName("register: email viết hoa được chuẩn hoá về chữ thường")
    void register_normalisesEmail() {
        String upper = "MiXeD-" + UUID.randomUUID() + "@SeApp.DEV";

        AuthResponse response = authService.register(new RegisterRequest(upper, "secret123", "Test"));

        assertThat(response.user().email()).isEqualTo(upper.toLowerCase());
    }

    @Test
    @DisplayName("login: mật khẩu đúng thì trả token")
    void login_returnsToken() {
        authService.register(new RegisterRequest(email, "secret123", "Nguyễn Văn A"));

        AuthResponse response = authService.login(new LoginRequest(email, "secret123"));

        assertThat(response.accessToken()).isNotBlank();
        assertThat(response.user().email()).isEqualTo(email);
    }

    @Test
    @DisplayName("login: mật khẩu sai thì báo lỗi 401")
    void login_rejectsWrongPassword() {
        authService.register(new RegisterRequest(email, "secret123", "Nguyễn Văn A"));

        assertThatThrownBy(() -> authService.login(new LoginRequest(email, "sai-mat-khau")))
                .isInstanceOf(BadCredentialsException.class);
    }

    @Test
    @DisplayName("login: tài khoản không tồn tại thì báo lỗi 401")
    void login_rejectsUnknownEmail() {
        assertThatThrownBy(() -> authService.login(new LoginRequest("khong-ton-tai@seapp.dev", "secret123")))
                .isInstanceOf(BadCredentialsException.class);
    }

    @Test
    @DisplayName("login: tài khoản bị khoá không đăng nhập được")
    void login_rejectsInactiveUser() {
        authService.register(new RegisterRequest(email, "secret123", "Nguyễn Văn A"));
        User user = userRepository.findByEmail(email).orElseThrow();
        user.setActive(false);
        userRepository.save(user);

        assertThatThrownBy(() -> authService.login(new LoginRequest(email, "secret123")))
                .isInstanceOf(BadCredentialsException.class);
    }

    @Test
    @DisplayName("me: trả về thông tin người dùng đang đăng nhập")
    void me_returnsUser() {
        AuthResponse registered = authService.register(new RegisterRequest(email, "secret123", "Nguyễn Văn A"));

        var dto = authService.me(registered.user().id());

        assertThat(dto.email()).isEqualTo(email);
        assertThat(dto.displayName()).isEqualTo("Nguyễn Văn A");
    }

    @Test
    @DisplayName("me: id không tồn tại thì báo lỗi 404")
    void me_failsWhenUserMissing() {
        assertThatThrownBy(() -> authService.me(UUID.randomUUID()))
                .isInstanceOf(ResourceNotFoundException.class);
    }
}
