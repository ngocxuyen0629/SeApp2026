package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.dto.project.ProjectResponse;
import com.seapp.dto.project.ProjectSummaryResponse;
import com.seapp.dto.project.UpdateProjectRequest;
import com.seapp.entity.User;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.JourneyStatus;
import com.seapp.enums.ProjectStatus;
import com.seapp.enums.UserRole;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

@SpringBootTest
@Transactional
class ProjectServiceTest {

    @Autowired
    private ProjectService projectService;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private UserRepository userRepository;

    private User user1;
    private User user2;

    @BeforeEach
    void setUp() {
        user1 = userRepository.save(User.builder()
                .email("phuc.owner@" + UUID.randomUUID() + ".dev")
                .password("hash123")
                .displayName("Phuc Owner")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        user2 = userRepository.save(User.builder()
                .email("stranger@" + UUID.randomUUID() + ".dev")
                .password("hash123")
                .displayName("Stranger User")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());
    }

    @Test
    @DisplayName("createProject: Tạo dự án thành công và khởi tạo tự động 6 stages")
    void createProject_success() {
        CreateProjectRequest req = new CreateProjectRequest(
                "AI in Healthcare",
                "Using LLMs to detect research gaps in cardiology literature",
                "Healthcare & AI"
        );

        ProjectResponse res = projectService.createProject(user1.getId(), req);

        assertThat(res.id()).isNotNull();
        assertThat(res.title()).isEqualTo("AI in Healthcare");
        assertThat(res.originalIdea()).isEqualTo("Using LLMs to detect research gaps in cardiology literature");
        assertThat(res.domain()).isEqualTo("Healthcare & AI");
        assertThat(res.status()).isEqualTo(ProjectStatus.ACTIVE);
        assertThat(res.currentStage()).isEqualTo(JourneyStage.IDEA_CLARIFICATION);
        assertThat(res.stages()).hasSize(6);

        // Stage đầu tiên IDEA_CLARIFICATION phải là IN_PROGRESS
        assertThat(res.stages().get(0).stage()).isEqualTo(JourneyStage.IDEA_CLARIFICATION);
        assertThat(res.stages().get(0).status()).isEqualTo(JourneyStatus.IN_PROGRESS);
        assertThat(res.stages().get(0).startedAt()).isNotNull();

        // Các stage sau phải là NOT_STARTED
        for (int i = 1; i < res.stages().size(); i++) {
            assertThat(res.stages().get(i).status()).isEqualTo(JourneyStatus.NOT_STARTED);
            assertThat(res.stages().get(i).startedAt()).isNull();
        }
    }

    @Test
    @DisplayName("getMyProjects: Chỉ trả về danh sách dự án của user hiện tại")
    void getMyProjects_returnsOnlyUserProjects() {
        projectService.createProject(user1.getId(), new CreateProjectRequest("Project 1", "Idea 1", "CS"));
        projectService.createProject(user1.getId(), new CreateProjectRequest("Project 2", "Idea 2", "AI"));
        projectService.createProject(user2.getId(), new CreateProjectRequest("User2 Project", "Idea 3", "Bio"));

        List<ProjectSummaryResponse> myProjects = projectService.getMyProjects(user1.getId());
        assertThat(myProjects).hasSize(2);
        assertThat(myProjects.stream().map(ProjectSummaryResponse::title))
                .containsExactlyInAnyOrder("Project 1", "Project 2");
    }

    @Test
    @DisplayName("getProjectDetail: Chống truy cập chéo (IDOR) - User khác không xem được dự án")
    void getProjectDetail_idorProtection() {
        ProjectResponse created = projectService.createProject(user1.getId(),
                new CreateProjectRequest("Secret Project", "Secret Idea", "Defense"));

        // User 1 xem thành công
        ProjectResponse detail = projectService.getProjectDetail(user1.getId(), created.id());
        assertThat(detail.id()).isEqualTo(created.id());

        // User 2 truy cập phải ném lỗi ResourceNotFoundException
        assertThatThrownBy(() -> projectService.getProjectDetail(user2.getId(), created.id()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("updateProject: Cập nhật tiêu đề, ý tưởng, domain, trạng thái")
    void updateProject_success() {
        ProjectResponse created = projectService.createProject(user1.getId(),
                new CreateProjectRequest("Old Title", "Old Idea", "Old Domain"));

        UpdateProjectRequest updateReq = new UpdateProjectRequest(
                "New Title",
                "New Idea",
                "New Domain",
                JourneyStage.LITERATURE_DISCOVERY,
                ProjectStatus.ARCHIVED
        );

        ProjectResponse updated = projectService.updateProject(user1.getId(), created.id(), updateReq);
        assertThat(updated.title()).isEqualTo("New Title");
        assertThat(updated.originalIdea()).isEqualTo("New Idea");
        assertThat(updated.domain()).isEqualTo("New Domain");
        assertThat(updated.currentStage()).isEqualTo(JourneyStage.LITERATURE_DISCOVERY);
        assertThat(updated.status()).isEqualTo(ProjectStatus.ARCHIVED);
    }

    @Test
    @DisplayName("updateStageStatus: Cập nhật tiến độ của stage và hoàn thành stage")
    void updateStageStatus_success() {
        ProjectResponse created = projectService.createProject(user1.getId(),
                new CreateProjectRequest("Stage Project", "Stage Idea", "Science"));

        ProjectResponse updated = projectService.updateStageStatus(
                user1.getId(),
                created.id(),
                JourneyStage.IDEA_CLARIFICATION,
                JourneyStatus.COMPLETED,
                "Clarified problem with advisor"
        );

        var firstStage = updated.stages().stream()
                .filter(s -> s.stage() == JourneyStage.IDEA_CLARIFICATION)
                .findFirst()
                .orElseThrow();

        assertThat(firstStage.status()).isEqualTo(JourneyStatus.COMPLETED);
        assertThat(firstStage.completionNote()).isEqualTo("Clarified problem with advisor");
        assertThat(firstStage.completedAt()).isNotNull();
    }

    @Test
    @DisplayName("deleteProject: Xóa dự án thành công và không thể truy cập lại")
    void deleteProject_success() {
        ProjectResponse created = projectService.createProject(user1.getId(),
                new CreateProjectRequest("To Delete", "Idea", "Domain"));

        projectService.deleteProject(user1.getId(), created.id());

        assertThatThrownBy(() -> projectService.getProjectDetail(user1.getId(), created.id()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("titleLocked: false khi tạo nhanh, true khi nhập tên tay hoặc đổi tên")
    void titleLocked_tracksCustomAndRenamedTitles() {
        ProjectResponse quick = projectService.createProject(user1.getId(),
                new CreateProjectRequest("Quick idea...", "Quick idea full text", null, false));
        assertThat(projectRepository.findById(quick.id()).orElseThrow().isTitleLocked()).isFalse();

        projectService.updateProject(user1.getId(), quick.id(),
                new UpdateProjectRequest("Custom renamed title", null, null, null, null));
        assertThat(projectRepository.findById(quick.id()).orElseThrow().isTitleLocked()).isTrue();

        ProjectResponse manual = projectService.createProject(user1.getId(),
                new CreateProjectRequest("Manual title", "Idea", "CS", true));
        assertThat(projectRepository.findById(manual.id()).orElseThrow().isTitleLocked()).isTrue();
    }
}
