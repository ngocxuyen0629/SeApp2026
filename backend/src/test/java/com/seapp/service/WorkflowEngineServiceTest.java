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

import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.dto.project.ProjectResponse;
import com.seapp.dto.workflow.AdvanceStageRequest;
import com.seapp.dto.workflow.JourneyProgressResponse;
import com.seapp.entity.Paper;
import com.seapp.entity.PaperAnalysis;
import com.seapp.entity.ProblemProfile;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.DirectionStatus;
import com.seapp.enums.ExtractionStatus;
import com.seapp.enums.GapOrigin;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.JourneyStatus;
import com.seapp.enums.ProjectStatus;
import com.seapp.enums.RelevanceStatus;
import com.seapp.enums.UserRole;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.PaperAnalysisRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProblemProfileRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

@SpringBootTest
@Transactional
class WorkflowEngineServiceTest {

    @Autowired
    private WorkflowEngineService workflowEngineService;

    @Autowired
    private ProjectService projectService;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private ProblemProfileRepository problemProfileRepository;

    @Autowired
    private ProjectPaperRepository projectPaperRepository;

    @Autowired
    private PaperRepository paperRepository;

    @Autowired
    private PaperAnalysisRepository paperAnalysisRepository;

    @Autowired
    private ResearchGapRepository researchGapRepository;

    @Autowired
    private ResearchDirectionRepository researchDirectionRepository;

    private User owner;
    private User stranger;
    private UUID projectId;

    @BeforeEach
    void setUp() {
        owner = userRepository.save(User.builder()
                .email("owner." + UUID.randomUUID() + "@test.com")
                .password("hash")
                .displayName("Owner")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        stranger = userRepository.save(User.builder()
                .email("stranger." + UUID.randomUUID() + "@test.com")
                .password("hash")
                .displayName("Stranger")
                .role(UserRole.USER)
                .emailVerified(true)
                .build());

        ProjectResponse p = projectService.createProject(owner.getId(), new CreateProjectRequest(
                "AI-driven Testing",
                "Automated test case generation with LLMs",
                "Software Engineering"
        ));
        projectId = p.id();
    }

    @Test
    @DisplayName("getJourneyProgress trả về đầy đủ 6 chặng với chặng 1 IN_PROGRESS")
    void testGetJourneyProgressInitial() {
        JourneyProgressResponse progress = workflowEngineService.getJourneyProgress(owner.getId(), projectId);

        assertThat(progress).isNotNull();
        assertThat(progress.currentStage()).isEqualTo(JourneyStage.IDEA_CLARIFICATION);
        assertThat(progress.overallProgressPercentage()).isEqualTo(0);
        assertThat(progress.stages()).hasSize(6);

        // Chặng 0: IDEA_CLARIFICATION
        var stage0 = progress.stages().get(0);
        assertThat(stage0.stage()).isEqualTo(JourneyStage.IDEA_CLARIFICATION);
        assertThat(stage0.status()).isEqualTo(JourneyStatus.IN_PROGRESS);
        assertThat(stage0.isUnlocked()).isTrue();

        // Chặng 1: LITERATURE_DISCOVERY
        var stage1 = progress.stages().get(1);
        assertThat(stage1.stage()).isEqualTo(JourneyStage.LITERATURE_DISCOVERY);
        assertThat(stage1.status()).isEqualTo(JourneyStatus.NOT_STARTED);
    }

    @Test
    @DisplayName("IDOR: Người dùng không sở hữu project sẽ bị ném ResourceNotFoundException")
    void testIdorProtection() {
        assertThatThrownBy(() -> workflowEngineService.getJourneyProgress(stranger.getId(), projectId))
                .isInstanceOf(ResourceNotFoundException.class);

        assertThatThrownBy(() -> workflowEngineService.advanceStage(
                stranger.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "Done")))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("Guard 1 (IDEA_CLARIFICATION): Thất bại nếu chưa có ProblemProfile và không có note")
    void testGuardIdeaClarificationFailsWithoutConditions() {
        assertThatThrownBy(() -> workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "")))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    ApiException apiEx = (ApiException) e;
                    assertThat(apiEx.getErrorCode()).isEqualTo(ErrorCode.INVALID_REQUEST);
                });
    }

    @Test
    @DisplayName("Guard 1 (IDEA_CLARIFICATION): Thành công khi có ProblemProfile")
    void testGuardIdeaClarificationSucceedsWithProblemProfile() {
        ResearchProject project = projectRepository.findById(projectId).orElseThrow();
        problemProfileRepository.save(ProblemProfile.builder()
                .project(project)
                .profileData(java.util.Map.of("coreProblem", "Test problem"))
                .version(1)
                .build());

        JourneyProgressResponse response = workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "Problem profile created"));

        assertThat(response.stages().get(0).status()).isEqualTo(JourneyStatus.COMPLETED);
        assertThat(response.stages().get(1).status()).isEqualTo(JourneyStatus.IN_PROGRESS);
        assertThat(response.currentStage()).isEqualTo(JourneyStage.LITERATURE_DISCOVERY);
        assertThat(response.overallProgressPercentage()).isGreaterThan(0);
    }

    @Test
    @DisplayName("Guard 2 (LITERATURE_DISCOVERY): Kiểm tra điều kiện bài báo SELECTED")
    void testGuardLiteratureDiscovery() {
        // Hoàn thành stage 0 trước
        workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "Manual confirm"));

        // Thử advance stage 1 khi chưa có bài báo SELECTED -> Thất bại
        assertThatThrownBy(() -> workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.LITERATURE_DISCOVERY, null)))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).getErrorCode()).isEqualTo(ErrorCode.INVALID_REQUEST));

        // Thêm bài báo SELECTED
        ResearchProject project = projectRepository.findById(projectId).orElseThrow();
        Paper paper = paperRepository.save(Paper.builder()
                .title("A survey on LLM testing")
                .doi("10.1234/test.2026")
                .build());

        projectPaperRepository.save(ProjectPaper.builder()
                .project(project)
                .paper(paper)
                .relevanceStatus(RelevanceStatus.SELECTED)
                .build());

        // Advance stage 1 thành công
        JourneyProgressResponse response = workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.LITERATURE_DISCOVERY, "Selected top paper"));

        assertThat(response.stages().get(1).status()).isEqualTo(JourneyStatus.COMPLETED);
        assertThat(response.stages().get(2).status()).isEqualTo(JourneyStatus.IN_PROGRESS);
        assertThat(response.currentStage()).isEqualTo(JourneyStage.PAPER_ANALYSIS);
    }

    @Test
    @DisplayName("Guard 3 (PAPER_ANALYSIS): Kiểm tra điều kiện phân tích ma trận COMPLETED")
    void testGuardPaperAnalysis() {
        ResearchProject project = projectRepository.findById(projectId).orElseThrow();
        Paper paper = paperRepository.save(Paper.builder()
                .title("LLM testing methods")
                .build());
        projectPaperRepository.save(ProjectPaper.builder()
                .project(project)
                .paper(paper)
                .relevanceStatus(RelevanceStatus.SELECTED)
                .build());

        // Hoàn thành stage 0 và 1
        workflowEngineService.advanceStage(owner.getId(), projectId, new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "Note"));
        workflowEngineService.advanceStage(owner.getId(), projectId, new AdvanceStageRequest(JourneyStage.LITERATURE_DISCOVERY, "Note"));

        // Cố advance stage 2 khi chưa có phân tích COMPLETED
        assertThatThrownBy(() -> workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.PAPER_ANALYSIS, null)))
                .isInstanceOf(ApiException.class);

        // Tạo PaperAnalysis COMPLETED
        paperAnalysisRepository.save(PaperAnalysis.builder()
                .project(project)
                .paper(paper)
                .extractionStatus(ExtractionStatus.COMPLETED)
                .researchProblem("Problem statement")
                .build());

        JourneyProgressResponse response = workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.PAPER_ANALYSIS, "Matrix completed"));

        assertThat(response.stages().get(2).status()).isEqualTo(JourneyStatus.COMPLETED);
        assertThat(response.stages().get(3).status()).isEqualTo(JourneyStatus.IN_PROGRESS);
    }

    @Test
    @DisplayName("Guard 4 & 5 & 6: Chuyển qua toàn bộ 6 chặng và hoàn thành dự án")
    void testCompleteFullJourney() {
        ResearchProject project = projectRepository.findById(projectId).orElseThrow();
        Paper paper = paperRepository.save(Paper.builder().title("Comprehensive Study").build());
        projectPaperRepository.save(ProjectPaper.builder().project(project).paper(paper).relevanceStatus(RelevanceStatus.SELECTED).build());
        paperAnalysisRepository.save(PaperAnalysis.builder().project(project).paper(paper).extractionStatus(ExtractionStatus.COMPLETED).build());

        ResearchGap gap = researchGapRepository.save(ResearchGap.builder()
                .project(project)
                .title("Lack of benchmark datasets")
                .description("No public benchmark for prompt testing")
                .gapType(GapType.METHODOLOGICAL)
                .claimOrigin(GapOrigin.POTENTIAL_GAP)
                .verificationStatus(GapVerificationStatus.EVIDENCE_SUPPORTED)
                .build());

        researchDirectionRepository.save(ResearchDirection.builder()
                .project(project)
                .gap(gap)
                .title("Building unified benchmark for LLM test synthesis")
                .selectionStatus(DirectionStatus.SELECTED)
                .build());

        // Stage 0 -> 1
        workflowEngineService.advanceStage(owner.getId(), projectId, new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "Done 0"));
        // Stage 1 -> 2
        workflowEngineService.advanceStage(owner.getId(), projectId, new AdvanceStageRequest(JourneyStage.LITERATURE_DISCOVERY, "Done 1"));
        // Stage 2 -> 3
        workflowEngineService.advanceStage(owner.getId(), projectId, new AdvanceStageRequest(JourneyStage.PAPER_ANALYSIS, "Done 2"));
        // Stage 3 -> 4
        workflowEngineService.advanceStage(owner.getId(), projectId, new AdvanceStageRequest(JourneyStage.GAP_DISCOVERY, "Done 3"));
        // Stage 4 -> 5
        workflowEngineService.advanceStage(owner.getId(), projectId, new AdvanceStageRequest(JourneyStage.GAP_VERIFICATION, "Done 4"));
        // Stage 5 -> COMPLETE
        JourneyProgressResponse finalProgress = workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.DIRECTION_SELECTION, "Done 5"));

        assertThat(finalProgress.overallProgressPercentage()).isEqualTo(100);
        ResearchProject updatedProject = projectRepository.findById(projectId).orElseThrow();
        assertThat(updatedProject.getStatus()).isEqualTo(ProjectStatus.COMPLETED);
    }

    @Test
    @DisplayName("Không được phép hoàn thành chặng đã hoàn thành hoặc chặng chưa kích hoạt")
    void testInvalidStageTransitions() {
        // Cố hoàn thành chặng LITERATURE_DISCOVERY khi nó đang là NOT_STARTED
        assertThatThrownBy(() -> workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.LITERATURE_DISCOVERY, "Premature attempt")))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("hiện chưa được kích hoạt");

        // Hoàn thành stage 0
        workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "Confirmed"));

        // Thử hoàn thành lại stage 0
        assertThatThrownBy(() -> workflowEngineService.advanceStage(
                owner.getId(),
                projectId,
                new AdvanceStageRequest(JourneyStage.IDEA_CLARIFICATION, "Duplicate attempt")))
                .isInstanceOf(ApiException.class)
                .hasMessageContaining("đã được hoàn thành trước đó");
    }

    @Test
    @DisplayName("autoAdvanceIfEligible tự động advance stage khi thỏa mãn guard")
    void testAutoAdvanceIfEligible() {
        ResearchProject project = projectRepository.findById(projectId).orElseThrow();
        problemProfileRepository.save(ProblemProfile.builder()
                .project(project)
                .profileData(java.util.Map.of("coreProblem", "Auto advance test"))
                .version(1)
                .build());

        boolean advanced = workflowEngineService.autoAdvanceIfEligible(projectId, JourneyStage.IDEA_CLARIFICATION);
        assertThat(advanced).isTrue();

        JourneyProgressResponse progress = workflowEngineService.getJourneyProgress(owner.getId(), projectId);
        assertThat(progress.stages().get(0).status()).isEqualTo(JourneyStatus.COMPLETED);
        assertThat(progress.stages().get(1).status()).isEqualTo(JourneyStatus.IN_PROGRESS);
    }
}
