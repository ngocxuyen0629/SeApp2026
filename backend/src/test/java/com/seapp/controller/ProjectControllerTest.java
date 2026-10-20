package com.seapp.controller;

import static org.hamcrest.Matchers.hasSize;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.WebApplicationContext;

import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.dto.project.ProjectResponse;
import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;
import com.seapp.service.ProjectService;

@SpringBootTest
@Transactional
class ProjectControllerTest {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private JwtUtils jwtUtils;

    @Autowired
    private ProjectService projectService;

    private MockMvc mockMvc;
    private User owner;
    private User stranger;
    private String ownerToken;
    private String strangerToken;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();

        owner = userRepository.save(User.builder()
                .email("owner-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret123"))
                .displayName("Project Owner")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        stranger = userRepository.save(User.builder()
                .email("stranger-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret123"))
                .displayName("Stranger")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        ownerToken = jwtUtils.generateToken(owner);
        strangerToken = jwtUtils.generateToken(stranger);
    }

    @Test
    @DisplayName("POST /api/projects: Tạo dự án mới thành công (201 Created)")
    void createProject_success() throws Exception {
        String body = """
                {
                  "title": "Quantum Computing in Drug Discovery",
                  "originalIdea": "Exploring quantum simulation algorithms for molecular docking",
                  "domain": "Biotechnology"
                }
                """;

        mockMvc.perform(post("/api/projects")
                .header("Authorization", "Bearer " + ownerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status").value("success"))
                .andExpect(jsonPath("$.data.title").value("Quantum Computing in Drug Discovery"))
                .andExpect(jsonPath("$.data.domain").value("Biotechnology"))
                .andExpect(jsonPath("$.data.currentStage").value("IDEA_CLARIFICATION"))
                .andExpect(jsonPath("$.data.stages", hasSize(6)));
    }

    @Test
    @DisplayName("POST /api/projects: 401 Unauthorized khi thiếu Token")
    void createProject_unauthorized() throws Exception {
        String body = """
                {
                  "title": "No Auth",
                  "originalIdea": "No Idea"
                }
                """;

        mockMvc.perform(post("/api/projects")
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
                .andExpect(status().isUnauthorized());
    }

    @Test
    @DisplayName("POST /api/projects: 400 Bad Request khi thiếu trường bắt buộc")
    void createProject_badRequest() throws Exception {
        String body = """
                {
                  "title": "",
                  "originalIdea": ""
                }
                """;

        mockMvc.perform(post("/api/projects")
                .header("Authorization", "Bearer " + ownerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
                .andExpect(status().isBadRequest());
    }

    @Test
    @DisplayName("GET /api/projects: Lấy danh sách dự án của user hiện tại (200 OK)")
    void getMyProjects_success() throws Exception {
        projectService.createProject(owner.getId(), new CreateProjectRequest("Project 1", "Idea 1", "Domain 1"));
        projectService.createProject(owner.getId(), new CreateProjectRequest("Project 2", "Idea 2", "Domain 2"));
        projectService.createProject(stranger.getId(), new CreateProjectRequest("Stranger Project", "Idea 3", "Domain 3"));

        mockMvc.perform(get("/api/projects")
                .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("success"))
                .andExpect(jsonPath("$.data", hasSize(2)));
    }

    @Test
    @DisplayName("GET /api/projects/{id}: Xem chi tiết 200 OK và chống IDOR 404 cho stranger")
    void getProjectDetail_idorProtection() throws Exception {
        ProjectResponse project = projectService.createProject(owner.getId(),
                new CreateProjectRequest("Target Project", "Target Idea", "AI"));

        // Owner xem thành công
        mockMvc.perform(get("/api/projects/{id}", project.id())
                .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.id").value(project.id().toString()))
                .andExpect(jsonPath("$.data.title").value("Target Project"));

        // Stranger xem bị 404
        mockMvc.perform(get("/api/projects/{id}", project.id())
                .header("Authorization", "Bearer " + strangerToken))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("PUT /api/projects/{id}: Cập nhật thông tin dự án thành công (200 OK)")
    void updateProject_success() throws Exception {
        ProjectResponse project = projectService.createProject(owner.getId(),
                new CreateProjectRequest("Initial Title", "Initial Idea", "General"));

        String updateBody = """
                {
                  "title": "Updated Title",
                  "originalIdea": "Refined Idea",
                  "domain": "Machine Learning",
                  "status": "ACTIVE"
                }
                """;

        mockMvc.perform(put("/api/projects/{id}", project.id())
                .header("Authorization", "Bearer " + ownerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content(updateBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("Updated Title"))
                .andExpect(jsonPath("$.data.originalIdea").value("Refined Idea"))
                .andExpect(jsonPath("$.data.domain").value("Machine Learning"));
    }

    @Test
    @DisplayName("PUT /api/projects/{id}/stages/{stage}: Cập nhật trạng thái stage (200 OK)")
    void updateStageStatus_success() throws Exception {
        ProjectResponse project = projectService.createProject(owner.getId(),
                new CreateProjectRequest("Journey Project", "Idea", "CS"));

        String stageBody = """
                {
                  "status": "COMPLETED",
                  "completionNote": "Done with idea clarification"
                }
                """;

        mockMvc.perform(put("/api/projects/{id}/stages/{stage}", project.id(), "IDEA_CLARIFICATION")
                .header("Authorization", "Bearer " + ownerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content(stageBody))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("success"));
    }

    @Test
    @DisplayName("DELETE /api/projects/{id}: Xóa dự án thành công (200 OK)")
    void deleteProject_success() throws Exception {
        ProjectResponse project = projectService.createProject(owner.getId(),
                new CreateProjectRequest("Delete Me", "Idea", "CS"));

        mockMvc.perform(delete("/api/projects/{id}", project.id())
                .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("success"));

        // Truy vấn lại phải trả về 404
        mockMvc.perform(get("/api/projects/{id}", project.id())
                .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isNotFound());
    }
}
