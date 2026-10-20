package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

@SpringBootTest
@Transactional
class ProjectAccessServiceTest {

    @Autowired
    private ProjectAccessService projectAccess;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private UserRepository userRepository;

    private User owner;
    private User stranger;
    private ResearchProject project;

    @BeforeEach
    void setUp() {
        owner = userRepository.save(User.builder()
                .email("owner-" + UUID.randomUUID() + "@seapp.dev")
                .password("hash")
                .displayName("Owner")
                .role(UserRole.USER)
                .build());
        stranger = userRepository.save(User.builder()
                .email("stranger-" + UUID.randomUUID() + "@seapp.dev")
                .password("hash")
                .displayName("Stranger")
                .role(UserRole.USER)
                .build());
        project = projectRepository.save(ResearchProject.builder()
                .user(owner)
                .title("Dự án")
                .originalIdea("Ý tưởng")
                .build());
    }

    @Test
    @DisplayName("Chủ dự án được trả về đúng dự án")
    void requireOwned_returnsProjectForOwner() {
        assertThat(projectAccess.requireOwned(owner.getId(), project.getId()).getId()).isEqualTo(project.getId());
    }

    @Test
    @DisplayName("Người không sở hữu dự án bị báo 404 (không lộ rằng dự án tồn tại)")
    void requireOwned_rejectsForeignUser() {
        assertThatThrownBy(() -> projectAccess.requireOwned(stranger.getId(), project.getId()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("Dự án không tồn tại cũng trả về 404")
    void requireOwned_rejectsMissingProject() {
        assertThatThrownBy(() -> projectAccess.requireOwned(owner.getId(), UUID.randomUUID()))
                .isInstanceOf(ResourceNotFoundException.class);
    }
}
