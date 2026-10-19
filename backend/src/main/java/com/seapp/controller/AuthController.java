package com.seapp.controller;

import com.seapp.dto.LoginRequest;
import com.seapp.dto.LoginResponse;
import com.seapp.entity.User;
import com.seapp.repository.UserRepository;
import com.seapp.security.CustomUserDetails;
import com.seapp.security.JwtUtils;
import com.seapp.security.CustomUserDetailsService;
import org.springframework.http.ResponseEntity;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import jakarta.validation.Valid;

@RestController
@RequestMapping("/api/auth")
public class AuthController {

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;
    private final JwtUtils jwtUtils;
    private final CustomUserDetailsService userDetailsService;

    public AuthController(UserRepository userRepository,
                          PasswordEncoder passwordEncoder,
                          JwtUtils jwtUtils,
                          CustomUserDetailsService userDetailsService) {
        this.userRepository = userRepository;
        this.passwordEncoder = passwordEncoder;
        this.jwtUtils = jwtUtils;
        this.userDetailsService = userDetailsService;
    }

    @PostMapping("/register")
    public ResponseEntity<com.seapp.dto.ApiResponse<LoginResponse>> register(@Valid @RequestBody LoginRequest req) {
        if (userRepository.existsByEmail(req.email())) {
            throw new IllegalArgumentException("Email already registered: " + req.email());
        }
        com.seapp.entity.User user = new com.seapp.entity.User();
        user.setEmail(req.email());
        user.setPassword(passwordEncoder.encode(req.password()));
        user.setRole(com.seapp.enums.UserRole.USER);
        user.setActive(true);
        user = userRepository.save(user);
        String token = jwtUtils.generateToken(user);
        LoginResponse lr = new LoginResponse(token, user.getEmail(), user.getRole().name());
        return com.seapp.dto.ApiResponse.created(lr);
    }

    @PostMapping("/login")
    public ResponseEntity<com.seapp.dto.ApiResponse<LoginResponse>> login(@Valid @RequestBody LoginRequest req) {
        User user = userRepository.findByEmail(req.email())
                .orElseThrow(() -> new org.springframework.security.authentication.BadCredentialsException("bad"));
        if (!passwordEncoder.matches(req.password(), user.getPassword())) {
            throw new org.springframework.security.authentication.BadCredentialsException("bad");
        }
        String token = jwtUtils.generateToken(user);
        LoginResponse lr = new LoginResponse(token, user.getEmail(), user.getRole().name());
        return com.seapp.dto.ApiResponse.success(lr);
    }
}