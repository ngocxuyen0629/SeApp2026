package com.seapp.security;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Date;
import java.util.UUID;

import javax.crypto.SecretKey;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;

import com.seapp.entity.User;
import com.seapp.enums.UserRole;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;

class JwtUtilsTest {

    private JwtUtils jwtUtils;

    @BeforeEach
    void setUp() {
        jwtUtils = new JwtUtils();
        ReflectionTestUtils.setField(jwtUtils, "jwtSecret",
                "test-secret-test-secret-test-secret-test-secret");
        ReflectionTestUtils.setField(jwtUtils, "jwtExpirationMinutes", 30L);
    }

    private SecretKey signingKey() {
        return ReflectionTestUtils.invokeMethod(jwtUtils, "getSigningKey");
    }

    private User givenUser() {        return User.builder()
                .id(UUID.randomUUID())
                .email("minh@seapp.dev")
                .password("hash")
                .displayName("Minh")
                .role(UserRole.USER)
                .build();
    }

    @Test
    @DisplayName("Token ký và xác thực thành công, chứa đúng user id và role")
    void generateToken_containsUserClaims() {
        User user = givenUser();

        String token = jwtUtils.generateToken(user);

        assertThat(jwtUtils.validateToken(token)).isTrue();
        assertThat(jwtUtils.getEmailFromToken(token)).isEqualTo("minh@seapp.dev");

        Claims claims = Jwts.parser()
                .verifyWith(signingKey())
                .build()
                .parseSignedClaims(token)
                .getPayload();
        assertThat(claims.get("userId", String.class)).isEqualTo(user.getId().toString());
        assertThat(claims.get("role", String.class)).isEqualTo("USER");
    }

    @Test
    @DisplayName("Token hết hạn thì không hợp lệ")
    void validateToken_rejectsExpiredToken() {
        String expired = Jwts.builder()
                .subject("minh@seapp.dev")
                .issuedAt(new Date(System.currentTimeMillis() - 10_000))
                .expiration(new Date(System.currentTimeMillis() - 1_000))
                .signWith(signingKey())
                .compact();

        assertThat(jwtUtils.validateToken(expired)).isFalse();
    }

    @Test
    @DisplayName("Chuỗi bị sửa thì không hợp lệ")
    void validateToken_rejectsTamperedToken() {
        String token = jwtUtils.generateToken(givenUser());

        assertThat(jwtUtils.validateToken(token + "x")).isFalse();
        assertThat(jwtUtils.validateToken("khong-phai-token")).isFalse();
    }
}
