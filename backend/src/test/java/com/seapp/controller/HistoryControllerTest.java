package com.seapp.controller;

import static org.hamcrest.Matchers.greaterThanOrEqualTo;
import static org.hamcrest.Matchers.is;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.WebApplicationContext;

import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.entity.AgentRun;
import com.seapp.entity.User;
import com.seapp.enums.AgentRunStatus;
import com.seapp.enums.AgentStepStatus;
import com.seapp.enums.UserRole;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;
import com.seapp.service.ActivityHistoryService;
import com.seapp.service.ProjectService;

@SpringBootTest
@Transactional
class HistoryControllerTest {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ProjectService projectService;

    @Autowired
    private ActivityHistoryService activityHistoryService;

    @Autowired
    private JwtUtils jwtUtils;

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
                .email("history.owner." + UUID.randomUUID() + "@test.com")
                .password("hash")
                .displayName("History Owner")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        stranger = userRepository.save(User.builder()
                .email("history.stranger." + UUID.randomUUID() + "@test.com")
                .password("hash")
                .displayName("History Stranger")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        ownerToken = "Bearer " + jwtUtils.generateToken(owner);
        strangerToken = "Bearer " + jwtUtils.generateToken(stranger);

        var p = projectService.createProject(owner.getId(), new CreateProjectRequest(
                "History Test Project",
                "Testing history and agent tracking",
                "Domain"
        ));
        projectId = p.id();
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/history: Lấy timeline hoạt động thành công")
    void testGetTimelineSuccess() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/history", projectId)
                        .header("Authorization", ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status", is("success")))
                .andExpect(jsonPath("$.data.content.length()", greaterThanOrEqualTo(1)));
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/history: IDOR trả về 404 cho stranger")
    void testGetTimelineIdor() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/history", projectId)
                        .header("Authorization", strangerToken))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/agent-runs và detail: Truy vấn danh sách và chi tiết log của Agent")
    void testGetAgentRunsAndDetail() throws Exception {
        // Tạo 1 agent run và ghi step
        AgentRun run = activityHistoryService.startAgentRun(projectId, "LITERATURE_EXTRACTION", "{\"doi\":\"10.1234\"}", 3);
        activityHistoryService.logStep(run.getId(), "FETCH_METADATA", 1, null, "{\"title\":\"Paper\"}", AgentStepStatus.COMPLETED, 120L, null);
        activityHistoryService.completeAgentRun(run.getId(), AgentRunStatus.COMPLETED, "{\"result\":\"success\"}", "All steps finished", null);

        // GET /agent-runs
        mockMvc.perform(get("/api/projects/{projectId}/agent-runs", projectId)
                        .header("Authorization", ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status", is("success")))
                .andExpect(jsonPath("$.data.content.length()", is(1)))
                .andExpect(jsonPath("$.data.content[0].workflowType", is("LITERATURE_EXTRACTION")))
                .andExpect(jsonPath("$.data.content[0].status", is("COMPLETED")))
                .andExpect(jsonPath("$.data.content[0].steps.length()", is(1)))
                .andExpect(jsonPath("$.data.content[0].steps[0].stepName", is("FETCH_METADATA")));

        // GET /agent-runs/{runId}
        mockMvc.perform(get("/api/projects/{projectId}/agent-runs/{runId}", projectId, run.getId())
                        .header("Authorization", ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status", is("success")))
                .andExpect(jsonPath("$.data.id", is(run.getId().toString())))
                .andExpect(jsonPath("$.data.workflowType", is("LITERATURE_EXTRACTION")));

        // Stranger truy cập agent run -> 404
        mockMvc.perform(get("/api/projects/{projectId}/agent-runs/{runId}", projectId, run.getId())
                        .header("Authorization", strangerToken))
                .andExpect(status().isNotFound());
    }
}
