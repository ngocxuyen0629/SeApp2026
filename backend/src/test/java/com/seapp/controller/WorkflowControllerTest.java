package com.seapp.controller;

import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.is;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.WebApplicationContext;

import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.dto.workflow.AdvanceStageRequest;
import com.seapp.entity.User;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.UserRole;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;
import com.seapp.service.ProjectService;

import tools.jackson.databind.ObjectMapper;

@SpringBootTest
@Transactional
class WorkflowControllerTest {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ProjectService projectService;

    @Autowired
    private JwtUtils jwtUtils;

    @Autowired
    private ObjectMapper objectMapper;

    private MockMvc mockMvc;
    private User owner;
    private User stranger;
    private String ownerToken;
    private String strangerToken;
    private UUID projectId;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();

        owner = userRepository.save(User.builder()
                .email("journey.owner." + UUID.randomUUID() + "@test.com")
                .password("hash")
                .displayName("Journey Owner")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        stranger = userRepository.save(User.builder()
                .email("journey.stranger." + UUID.randomUUID() + "@test.com")
                .password("hash")
                .displayName("Journey Stranger")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        ownerToken = "Bearer " + jwtUtils.generateToken(owner);
        strangerToken = "Bearer " + jwtUtils.generateToken(stranger);

        var p = projectService.createProject(owner.getId(), new CreateProjectRequest(
                "Journey Workflow Project",
                "Testing workflow controller",
                "AI"
        ));
        projectId = p.id();
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/journey: Lấy tiến trình thành công")
    void testGetJourneyProgressSuccess() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/journey", projectId)
                        .header("Authorization", ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status", is("success")))
                .andExpect(jsonPath("$.data.currentStage", is("IDEA_CLARIFICATION")))
                .andExpect(jsonPath("$.data.overallProgressPercentage", is(0)))
                .andExpect(jsonPath("$.data.stages", hasSize(6)))
                .andExpect(jsonPath("$.data.stages[0].stage", is("IDEA_CLARIFICATION")))
                .andExpect(jsonPath("$.data.stages[0].status", is("IN_PROGRESS")))
                .andExpect(jsonPath("$.data.stages[0].isUnlocked", is(true)));
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/journey: Bị từ chối khi không có token (401)")
    void testGetJourneyProgressUnauthorized() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/journey", projectId))
                .andExpect(status().isUnauthorized());
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/journey: IDOR trả về 404 khi truy cập project của người khác")
    void testGetJourneyProgressIdor() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/journey", projectId)
                        .header("Authorization", strangerToken))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("POST /api/projects/{projectId}/journey/advance: Thành công khi user xác nhận ghi chú")
    void testAdvanceStageSuccess() throws Exception {
        AdvanceStageRequest req = new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "User verified idea");

        mockMvc.perform(post("/api/projects/{projectId}/journey/advance", projectId)
                        .header("Authorization", ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status", is("success")))
                .andExpect(jsonPath("$.data.currentStage", is("LITERATURE_DISCOVERY")))
                .andExpect(jsonPath("$.data.stages[0].status", is("COMPLETED")))
                .andExpect(jsonPath("$.data.stages[1].status", is("IN_PROGRESS")));
    }

    @Test
    @DisplayName("POST /api/projects/{projectId}/journey/advance: Thất bại 400 khi không đủ điều kiện guard")
    void testAdvanceStageGuardFail() throws Exception {
        AdvanceStageRequest req = new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "");

        mockMvc.perform(post("/api/projects/{projectId}/journey/advance", projectId)
                        .header("Authorization", ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status", is("error")))
                .andExpect(jsonPath("$.errorCode", is("INVALID_REQUEST")));
    }
}
