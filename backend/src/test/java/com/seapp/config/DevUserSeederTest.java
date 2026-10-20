package com.seapp.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.Optional;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.security.crypto.password.PasswordEncoder;

import com.seapp.entity.User;
import com.seapp.repository.UserRepository;

class DevUserSeederTest {

    private UserRepository userRepository;
    private PasswordEncoder passwordEncoder;
    private DevUserSeeder seeder;

    @BeforeEach
    void setUp() {
        userRepository = mock(UserRepository.class);
        passwordEncoder = mock(PasswordEncoder.class);
        when(passwordEncoder.encode(any())).thenAnswer(inv -> "hashed:" + inv.getArgument(0));
        when(userRepository.existsByEmail(any())).thenReturn(false);
        when(userRepository.save(any(User.class))).thenAnswer(inv -> inv.getArgument(0));
        seeder = new DevUserSeeder(userRepository, passwordEncoder);
    }

    @Test
    @DisplayName("Tao 4 tai khoan deu bi hash mat khau")
    void run_createsFourUsers() {
        seeder.run(null);

        ArgumentCaptor<User> captor = ArgumentCaptor.forClass(User.class);
        verify(userRepository, org.mockito.Mockito.times(4)).save(captor.capture());

        assertThat(captor.getAllValues()).extracting(User::getEmail)
                .containsExactlyInAnyOrder("admin@seapp.dev", "demo@seapp.dev", "alice@seapp.dev", "bob@seapp.dev");
        assertThat(captor.getAllValues()).allSatisfy(user -> {
            assertThat(user.getPassword()).startsWith("hashed:");
            assertThat(user.isActive()).isTrue();
            assertThat(user.isEmailVerified()).isTrue();
        });
    }

    @Test
    @DisplayName("Tai khoan da ton tai thi khong tao lai")
    void run_skipsExistingUsers() {
        when(userRepository.existsByEmail("admin@seapp.dev")).thenReturn(true);

        seeder.run(null);

        ArgumentCaptor<User> captor = ArgumentCaptor.forClass(User.class);
        verify(userRepository, org.mockito.Mockito.times(3)).save(captor.capture());
        assertThat(captor.getAllValues()).extracting(User::getEmail)
                .doesNotContain("admin@seapp.dev");
    }
}
