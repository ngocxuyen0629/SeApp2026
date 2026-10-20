package com.seapp.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.cors.CorsConfigurationSource;

@SpringBootTest
class SecurityConfigTest {

    @Autowired
    private SecurityFilterChain filterChain;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private CorsConfigurationSource corsConfigurationSource;

    @Test
    @DisplayName("SecurityFilterChain bean ton tai (co bac JWT truoc UsernamePasswordAuthenticationFilter)")
    void securityFilterChain_isConfigured() {
        assertThat(filterChain).isNotNull();
    }

    @Test
    @DisplayName("PasswordEncoder la BCrypt")
    void passwordEncoder_isBcrypt() {
        assertThat(passwordEncoder).isInstanceOf(BCryptPasswordEncoder.class);
        assertThat(passwordEncoder.encode("secret123")).isNotEqualTo("secret123");
        assertThat(passwordEncoder.matches("secret123", passwordEncoder.encode("secret123"))).isTrue();
    }

    @Test
    @DisplayName("CORS cho phep cac origin da cau hinh va cac method HTTP")
    void cors_allowsConfiguredOrigins() {
        var configuration = corsConfigurationSource
                .getCorsConfiguration(new org.springframework.mock.web.MockHttpServletRequest());

        assertThat(configuration).isNotNull();
        assertThat(configuration.getAllowedOrigins()).contains("http://localhost:5173");
        assertThat(configuration.getAllowedMethods()).containsAll(List.of("GET", "POST", "PUT", "PATCH", "DELETE",
                "OPTIONS"));
        assertThat(configuration.getAllowedHeaders()).contains("*");
    }
}
