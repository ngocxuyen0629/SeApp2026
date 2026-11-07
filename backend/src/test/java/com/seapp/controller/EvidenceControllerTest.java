package com.seapp.controller;

import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.is;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.Map;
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

import tools.jackson.databind.ObjectMapper;
import com.seapp.dto.evidence.CreateEvidenceRequest;
import com.seapp.dto.evidence.LinkEvidenceRequest;
import com.seapp.dto.evidence.UpdateEvidenceRequest;
import com.seapp.dto.evidence.VerifyEvidenceRequest;
import com.seapp.entity.Paper;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.GapOrigin;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.ProjectStatus;
import com.seapp.enums.RelationType;
import com.seapp.enums.UserRole;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

@SpringBootTest
@Transactional
class EvidenceControllerTest {

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private PaperRepository paperRepository;

    @Autowired
    private ResearchGapRepository gapRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private JwtUtils jwtUtils;

    @Autowired
    private ObjectMapper objectMapper;

    private MockMvc mockMvc;

    private User owner;
    private User stranger;
    private ResearchProject project;
    private Paper paper;
    private String ownerToken;
    private String strangerToken;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();

        owner = userRepository.save(User.builder()
                .email("ev-owner-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret"))
                .displayName("Owner")
                .role(UserRole.USER)
                .build());

        stranger = userRepository.save(User.builder()
                .email("ev-stranger-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret"))
                .displayName("Stranger")
                .role(UserRole.USER)
                .build());

        ownerToken = jwtUtils.generateToken(owner);
        strangerToken = jwtUtils.generateToken(stranger);

        project = projectRepository.save(ResearchProject.builder()
                .user(owner)
                .title("Testing Project")
                .originalIdea("Testing Evidence Controller")
                .status(ProjectStatus.ACTIVE)
                .build());

        paper = paperRepository.save(Paper.builder()
                .title("A Study on Code Generation")
                .publicationYear(2025)
                .publicationVenue("FSE")
                .build());
    }

    @Test
    @DisplayName("POST /api/projects/{projectId}/evidence tạo evidence thành công (201 Created)")
    void createEvidence_success() throws Exception {
        CreateEvidenceRequest req = new CreateEvidenceRequest(
                paper.getId(),
                null,
                null,
                "Our method improves pass@1 by 12%.",
                Map.of("page", 4),
                EvidenceType.RESEARCH_FINDING
        );

        mockMvc.perform(post("/api/projects/{projectId}/evidence", project.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.status", is("success")))
                .andExpect(jsonPath("$.data.evidenceText", is("Our method improves pass@1 by 12%.")))
                .andExpect(jsonPath("$.data.evidenceType", is("RESEARCH_FINDING")));
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/evidence trả về danh sách có phân trang")
    void listEvidence_success() throws Exception {
        CreateEvidenceRequest req = new CreateEvidenceRequest(
                paper.getId(), null, null, "Sample evidence for listing", Map.of(), EvidenceType.METHODOLOGY
        );

        mockMvc.perform(post("/api/projects/{projectId}/evidence", project.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isCreated());

        mockMvc.perform(get("/api/projects/{projectId}/evidence", project.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status", is("success")))
                .andExpect(jsonPath("$.data.content", hasSize(1)))
                .andExpect(jsonPath("$.data.content[0].evidenceText", is("Sample evidence for listing")));
    }

    @Test
    @DisplayName("PATCH /api/projects/{projectId}/evidence/{id}/verify thay đổi trạng thái thành công")
    void verifyEvidence_success() throws Exception {
        CreateEvidenceRequest req = new CreateEvidenceRequest(
                paper.getId(), null, null, "Needs verification quote", Map.of(), EvidenceType.OTHER
        );

        String createRes = mockMvc.perform(post("/api/projects/{projectId}/evidence", project.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();

        String evidenceId = objectMapper.readTree(createRes).path("data").path("id").asText();

        VerifyEvidenceRequest verifyReq = new VerifyEvidenceRequest(EvidenceVerificationStatus.REJECTED, null);

        mockMvc.perform(patch("/api/projects/{projectId}/evidence/{evidenceId}/verify", project.getId(), evidenceId)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(verifyReq)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.verificationStatus", is("REJECTED")));
    }

    @Test
    @DisplayName("POST /api/projects/{projectId}/gaps/{gapId}/evidence liên kết evidence vào gap")
    void linkEvidenceToGap_success() throws Exception {
        CreateEvidenceRequest req = new CreateEvidenceRequest(
                paper.getId(), null, null, "Evidence supporting gap", Map.of(), EvidenceType.AUTHOR_LIMITATION
        );
        String createRes = mockMvc.perform(post("/api/projects/{projectId}/evidence", project.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(req)))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();

        UUID evidenceId = UUID.fromString(objectMapper.readTree(createRes).path("data").path("id").asText());

        ResearchGap gap = gapRepository.save(ResearchGap.builder()
                .project(project)
                .title("Identified Gap")
                .description("Desc")
                .gapType(GapType.METHODOLOGICAL)
                .claimOrigin(GapOrigin.EXPLICIT_LIMITATION)
                .verificationStatus(GapVerificationStatus.PROPOSED)
                .build());

        LinkEvidenceRequest linkReq = new LinkEvidenceRequest(evidenceId, RelationType.SUPPORTING, "Explains why");

        mockMvc.perform(post("/api/projects/{projectId}/gaps/{gapId}/evidence", project.getId(), gap.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(linkReq)))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.relationshipType", is("SUPPORTING")));

        // Unlink
        mockMvc.perform(delete("/api/projects/{projectId}/gaps/{gapId}/evidence/{evidenceId}", project.getId(), gap.getId(), evidenceId)
                        .header("Authorization", "Bearer " + ownerToken)
                        .param("relationshipType", "SUPPORTING"))
                .andExpect(status().isNoContent());
    }

    @Test
    @DisplayName("Người lạ truy cập dự án của người khác bị 404 Not Found (chống IDOR)")
    void strangerIsForbidden() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/evidence", project.getId())
                        .header("Authorization", "Bearer " + strangerToken))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("Không có token đăng nhập bị 401 Unauthorized")
    void unauthenticatedIsRejected() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/evidence", project.getId()))
                .andExpect(status().isUnauthorized());
    }
}
