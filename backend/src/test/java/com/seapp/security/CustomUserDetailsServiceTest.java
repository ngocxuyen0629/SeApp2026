package com.seapp.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.when;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.test.util.ReflectionTestUtils;

import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.repository.UserRepository;

class CustomUserDetailsServiceTest {

    private UserRepository userRepository;
    private CustomUserDetailsService service;
    private User user;

    @BeforeEach
    void setUp() {
        userRepository = org.mockito.Mockito.mock(UserRepository.class);
        service = new CustomUserDetailsService(userRepository);
        user = User.builder()
                .id(UUID.randomUUID())
                .email("minh@seapp.dev")
                .password("hashed")
                .displayName("Minh")
                .role(UserRole.ADMIN)
                .build();
        when(userRepository.findByEmail("minh@seapp.dev")).thenReturn(java.util.Optional.of(user));
    }

    @Test
    @DisplayName("loadUserByUsername: tra ve UserDetails day du thong tin")
    void loadUserByUsername_returnsDetails() {
        CustomUserDetails details = (CustomUserDetails) service.loadUserByUsername("minh@seapp.dev");

        assertThat(details.getId()).isEqualTo(user.getId());
        assertThat(details.getUsername()).isEqualTo("minh@seapp.dev");
        assertThat(details.getPassword()).isEqualTo("hashed");
        assertThat(details.getAuthorities()).extracting(a -> a.getAuthority()).containsExactly("ROLE_ADMIN");
        assertThat(details.isEnabled()).isTrue();
        assertThat(details.isAccountNonExpired()).isTrue();
        assertThat(details.isAccountNonLocked()).isTrue();
        assertThat(details.isCredentialsNonExpired()).isTrue();
    }

    @Test
    @DisplayName("loadUserByUsername: email khong ton tai thi nem UsernameNotFoundException")
    void loadUserByUsername_throwsWhenMissing() {
        when(userRepository.findByEmail("khong-co@seapp.dev")).thenReturn(java.util.Optional.empty());

        assertThatThrownBy(() -> service.loadUserByUsername("khong-co@seapp.dev"))
                .isInstanceOf(UsernameNotFoundException.class)
                .hasMessageContaining("khong-co@seapp.dev");
    }

    @Test
    @DisplayName("CustomUserDetails: role USER sinh quyen ROLE_USER")
    void customUserDetails_mapsRole() {
        user.setRole(UserRole.USER);

        CustomUserDetails details = (CustomUserDetails) service.loadUserByUsername("minh@seapp.dev");

        assertThat(details.getAuthorities()).extracting(a -> a.getAuthority()).containsExactly("ROLE_USER");
    }
}
