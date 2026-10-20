package com.seapp.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockFilterChain;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.core.userdetails.UserDetails;
import org.springframework.test.util.ReflectionTestUtils;

import com.seapp.entity.User;
import com.seapp.enums.UserRole;

class JwtAuthenticationFilterTest {

    private JwtUtils jwtUtils;
    private CustomUserDetailsService userDetailsService;
    private JwtAuthenticationFilter filter;
    private User user;

    @BeforeEach
    void setUp() {
        jwtUtils = new JwtUtils();
        ReflectionTestUtils.setField(jwtUtils, "jwtSecret", "test-secret-test-secret-test-secret-test-secret");
        ReflectionTestUtils.setField(jwtUtils, "jwtExpirationMinutes", 30L);

        userDetailsService = mock(CustomUserDetailsService.class);
        filter = new JwtAuthenticationFilter(jwtUtils, userDetailsService);

        user = User.builder()
                .id(UUID.randomUUID())
                .email("minh@seapp.dev")
                .password("hashed")
                .displayName("Minh")
                .role(UserRole.USER)
                .build();
        when(userDetailsService.loadUserByUsername("minh@seapp.dev"))
                .thenReturn(new CustomUserDetails(user));
        SecurityContextHolder.clearContext();
    }

    @Test
    @DisplayName("Token hop le: dua nguoi dung vao SecurityContext")
    void filter_authenticatesValidToken() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader("Authorization", "Bearer " + jwtUtils.generateToken(user));
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, new MockFilterChain());

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNotNull();
        assertThat(SecurityContextHolder.getContext().getAuthentication().getName()).isEqualTo("minh@seapp.dev");
    }

    @Test
    @DisplayName("Khong co token: SecurityContext rong, request van tiep tuc")
    void filter_passesThroughWithoutToken() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        MockHttpServletResponse response = new MockHttpServletResponse();
        MockFilterChain chain = new MockFilterChain();

        filter.doFilter(request, response, chain);

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
        assertThat(chain.getRequest()).isSameAs(request);
    }

    @Test
    @DisplayName("Token hong: SecurityContext rong")
    void filter_ignoresInvalidToken() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader("Authorization", "Bearer token-hong-hop-le");
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, new MockFilterChain());

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }

    @Test
    @DisplayName("Header sai dinh dang (khong co 'Bearer ') thi khong xac thuc")
    void filter_ignoresMalformedHeader() throws Exception {
        MockHttpServletRequest request = new MockHttpServletRequest();
        request.addHeader("Authorization", jwtUtils.generateToken(user));
        MockHttpServletResponse response = new MockHttpServletResponse();

        filter.doFilter(request, response, new MockFilterChain());

        assertThat(SecurityContextHolder.getContext().getAuthentication()).isNull();
    }
}
