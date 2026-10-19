package com.seapp.config;

import java.util.List;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.ApplicationArguments;
import org.springframework.boot.ApplicationRunner;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Component;

import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.repository.UserRepository;

import lombok.RequiredArgsConstructor;

/** Creates a few known accounts for local testing. Disable with SEED_USERS=false (e.g. in production). */
@Component
@RequiredArgsConstructor
@ConditionalOnProperty(name = "seapp.seed.users", havingValue = "true")
public class DevUserSeeder implements ApplicationRunner {

    private static final Logger log = LoggerFactory.getLogger(DevUserSeeder.class);

    private record Seed(String email, String password, String displayName, UserRole role) {
    }

    private static final List<Seed> SEEDS = List.of(
            new Seed("admin@seapp.dev", "admin123", "Admin", UserRole.ADMIN),
            new Seed("demo@seapp.dev", "demo123", "Demo Researcher", UserRole.USER),
            new Seed("alice@seapp.dev", "alice123", "Alice Nguyen", UserRole.USER),
            new Seed("bob@seapp.dev", "bob123", "Bob Tran", UserRole.USER));

    private final UserRepository userRepository;
    private final PasswordEncoder passwordEncoder;

    @Override
    public void run(ApplicationArguments args) {
        for (Seed s : SEEDS) {
            if (userRepository.existsByEmail(s.email())) {
                continue;
            }
            userRepository.save(User.builder()
                    .email(s.email())
                    .password(passwordEncoder.encode(s.password()))
                    .displayName(s.displayName())
                    .role(s.role())
                    .emailVerified(true)
                    .build());
            log.info("Seeded test user {}", s.email());
        }
    }
}
