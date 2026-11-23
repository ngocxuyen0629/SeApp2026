package com.seapp.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasSize;
import static org.hamcrest.Matchers.is;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.request;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.UUID;
import java.util.stream.Stream;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpMethod;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.WebApplicationContext;

import tools.jackson.databind.ObjectMapper;
import com.seapp.dto.evidence.VerifyEvidenceRequest;
import com.seapp.entity.DirectionEvidence;
import com.seapp.entity.Evidence;
import com.seapp.entity.GapEvidence;
import com.seapp.entity.Paper;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.DirectionStatus;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.GapOrigin;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.ProjectStatus;
import com.seapp.enums.RelationType;
import com.seapp.enums.UserRole;
import com.seapp.repository.DirectionEvidenceRepository;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.GapEvidenceRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

@SpringBootTest
@Transactional
class EvidenceControllerTest {

    private static final String ORIGINAL_TEXT = "Our method improves pass@1 by 12%.";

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
    private ResearchDirectionRepository directionRepository;

    @Autowired
    private EvidenceRepository evidenceRepository;

    @Autowired
    private GapEvidenceRepository gapEvidenceRepository;

    @Autowired
    private DirectionEvidenceRepository directionEvidenceRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private JwtUtils jwtUtils;

    @Autowired
    private ObjectMapper objectMapper;

    private MockMvc mockMvc;

    private ResearchProject project;
    private ResearchGap gap;
    private ResearchDirection direction;
    private Evidence evidence;
    private String ownerToken;
    private String strangerToken;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();

        User owner = userRepository.save(User.builder()
                .email("ev-owner-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret"))
                .displayName("Owner")
                .role(UserRole.USER)
                .build());

        User stranger = userRepository.save(User.builder()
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

        Paper paper = paperRepository.save(Paper.builder()
                .title("A Study on Code Generation")
                .publicationYear(2025)
                .publicationVenue("FSE")
                .build());

        // Evidence is created internally by the system (paper analysis), never through the API.
        evidence = evidenceRepository.save(Evidence.builder()
                .project(project)
                .paper(paper)
                .evidenceText(ORIGINAL_TEXT)
                .evidenceType(EvidenceType.RESEARCH_FINDING)
                .originType(EvidenceOrigin.PAPER)
                .build());

        gap = gapRepository.save(ResearchGap.builder()
                .project(project)
                .title("Identified Gap")
                .description("Desc")
                .gapType(GapType.METHODOLOGICAL)
                .claimOrigin(GapOrigin.EXPLICIT_LIMITATION)
                .verificationStatus(GapVerificationStatus.PROPOSED)
                .build());

        direction = directionRepository.save(ResearchDirection.builder()
                .project(project)
                .title("Identified Direction")
                .selectionStatus(DirectionStatus.PROPOSED)
                .build());

        gapEvidenceRepository.save(GapEvidence.builder()
                .gap(gap)
                .evidence(evidence)
                .relationshipType(RelationType.SUPPORTING)
                .explanation("Explains why")
                .build());

        directionEvidenceRepository.save(DirectionEvidence.builder()
                .direction(direction)
                .evidence(evidence)
                .relationshipType(RelationType.SUPPORTING)
                .explanation("Motivates direction")
                .build());
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/evidence trả về danh sách có phân trang")
    void listEvidence_success() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/evidence", project.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status", is("success")))
                .andExpect(jsonPath("$.data.content", hasSize(1)))
                .andExpect(jsonPath("$.data.content[0].evidenceText", is(ORIGINAL_TEXT)));
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/evidence/stats trả về thống kê")
    void stats_success() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/evidence/stats", project.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.totalCount", is(1)));
    }

    @Test
    @DisplayName("GET /api/projects/{projectId}/evidence/{id} trả về chi tiết kèm liên kết")
    void detail_success() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/evidence/{evidenceId}", project.getId(), evidence.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.evidenceType", is("RESEARCH_FINDING")))
                .andExpect(jsonPath("$.data.gapLinks", hasSize(1)))
                .andExpect(jsonPath("$.data.directionLinks", hasSize(1)));
    }

    @Test
    @DisplayName("GET evidence theo gap và theo direction")
    void listByGapAndDirection_success() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/gaps/{gapId}/evidence", project.getId(), gap.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data", hasSize(1)))
                .andExpect(jsonPath("$.data[0].relationshipType", is("SUPPORTING")));

        mockMvc.perform(get("/api/projects/{projectId}/directions/{directionId}/evidence", project.getId(), direction.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data", hasSize(1)))
                .andExpect(jsonPath("$.data[0].relationshipType", is("SUPPORTING")));
    }

    @Test
    @DisplayName("PATCH /api/projects/{projectId}/evidence/{id}/verify thay đổi trạng thái thành công")
    void verifyEvidence_success() throws Exception {
        VerifyEvidenceRequest verifyReq = new VerifyEvidenceRequest(EvidenceVerificationStatus.REJECTED, null);

        mockMvc.perform(patch("/api/projects/{projectId}/evidence/{evidenceId}/verify", project.getId(), evidence.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(objectMapper.writeValueAsString(verifyReq)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.verificationStatus", is("REJECTED")));
    }

    static Stream<Arguments> removedWriteRoutes() {
        return Stream.of(
                // Path still has a GET/PATCH mapping -> 405 Method Not Allowed
                Arguments.of(HttpMethod.POST, "/evidence", 405),
                Arguments.of(HttpMethod.PUT, "/evidence/{evidenceId}", 405),
                Arguments.of(HttpMethod.DELETE, "/evidence/{evidenceId}", 405),
                Arguments.of(HttpMethod.POST, "/gaps/{gapId}/evidence", 405),
                Arguments.of(HttpMethod.POST, "/directions/{directionId}/evidence", 405),
                // No mapping remains for the path at all -> 404 Not Found
                Arguments.of(HttpMethod.DELETE, "/gaps/{gapId}/evidence/{evidenceId}", 404),
                Arguments.of(HttpMethod.DELETE, "/directions/{directionId}/evidence/{evidenceId}", 404)
        );
    }

    @ParameterizedTest(name = "{0} {1} -> {2}")
    @MethodSource("removedWriteRoutes")
    @DisplayName("Evidence chỉ được xem: các route ghi đã bị gỡ bỏ")
    void removedWriteRoutes_areNotServed(HttpMethod method, String route, int expectedStatus) throws Exception {
        String uri = "/api/projects/" + project.getId() + route
                .replace("{evidenceId}", evidence.getId().toString())
                .replace("{gapId}", gap.getId().toString())
                .replace("{directionId}", direction.getId().toString());

        mockMvc.perform(request(method, uri)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .param("relationshipType", "SUPPORTING")
                        .content("{\"evidenceId\":\"" + evidence.getId()
                                + "\",\"relationshipType\":\"SUPPORTING\",\"evidenceText\":\"changed\",\"evidenceType\":\"OTHER\"}"))
                .andExpect(status().is(expectedStatus))
                .andExpect(jsonPath("$.status", is("error")));

        assertThat(evidenceRepository.countByProjectId(project.getId())).isEqualTo(1);
        assertThat(evidenceRepository.findById(evidence.getId()))
                .get()
                .extracting(Evidence::getEvidenceText)
                .isEqualTo(ORIGINAL_TEXT);
        assertThat(gapEvidenceRepository.findByGapId(gap.getId())).hasSize(1);
        assertThat(directionEvidenceRepository.findByDirectionId(direction.getId())).hasSize(1);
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
