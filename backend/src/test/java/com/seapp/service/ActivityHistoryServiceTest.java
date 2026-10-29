package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Pageable;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.history.AgentRunDetailResponse;
import com.seapp.dto.history.HistoryEventResponse;
import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.dto.project.ProjectResponse;
import com.seapp.entity.AgentRun;
import com.seapp.entity.AgentStepLog;
import com.seapp.entity.Paper;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchJourneyStage;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.AgentRunStatus;
import com.seapp.enums.AgentStepStatus;
import com.seapp.enums.DirectionStatus;
import com.seapp.enums.GapOrigin;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.JourneyStatus;
import com.seapp.enums.RelevanceStatus;
import com.seapp.enums.UserRole;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchJourneyStageRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

@SpringBootTest
@Transactional
class ActivityHistoryServiceTest {

    @Autowired
    private ActivityHistoryService activityHistoryService;

    @Autowired
    private ProjectService projectService;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private ResearchJourneyStageRepository journeyStageRepository;

    @Autowired
    private ProjectPaperRepository projectPaperRepository;

    @Autowired
    private PaperRepository paperRepository;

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

        ProjectResponse p = projectService.createProject(owner.getId(), new CreateProjectRequest(
                "History Test Suite",
                "Verifying activity timeline and agent runs",
                "Software Engineering"
        ));
        projectId = p.id();
    }

    @Test
    @DisplayName("getProjectTimeline tổng hợp đúng sự kiện từ cả 5 nguồn và sắp xếp giảm dần theo thời gian")
    void testGetProjectTimelineAllSources() {
        ResearchProject project = projectRepository.findById(projectId).orElseThrow();
        Instant baseTime = Instant.now();

        // 1. Stage event (đã có từ createProject, hoàn thành stage 0)
        ResearchJourneyStage stage0 = journeyStageRepository.findByProjectIdAndStage(projectId, JourneyStage.IDEA_CLARIFICATION).orElseThrow();
        stage0.setStatus(JourneyStatus.COMPLETED);
        stage0.setCompletedAt(baseTime.plusSeconds(10));
        stage0.setCompletionNote("Clarified problem profile");
        journeyStageRepository.save(stage0);

        // 2. Paper event
        Paper paper = paperRepository.save(Paper.builder()
                .title("A Benchmark Study on LLMs")
                .doi("10.1000/182")
                .build());
        ProjectPaper pp = projectPaperRepository.save(ProjectPaper.builder()
                .project(project)
                .paper(paper)
                .relevanceStatus(RelevanceStatus.SELECTED)
                .addedAt(baseTime.plusSeconds(20))
                .reviewedAt(baseTime.plusSeconds(25))
                .build());

        // 3. Gap event
        ResearchGap gap = researchGapRepository.save(ResearchGap.builder()
                .project(project)
                .title("Missing evaluation metric for edge cases")
                .description("No standard metric exists for evaluating fine-tuned code generation models.")
                .gapType(GapType.EVALUATION)
                .claimOrigin(GapOrigin.POTENTIAL_GAP)
                .verificationStatus(GapVerificationStatus.EVIDENCE_SUPPORTED)
                .createdAt(baseTime.plusSeconds(30))
                .reviewedAt(baseTime.plusSeconds(35))
                .build());

        // 4. Direction event
        ResearchDirection direction = researchDirectionRepository.save(ResearchDirection.builder()
                .project(project)
                .gap(gap)
                .title("Developing AST-guided boundary test metric")
                .selectionStatus(DirectionStatus.SELECTED)
                .createdAt(baseTime.plusSeconds(40))
                .selectedAt(baseTime.plusSeconds(45))
                .build());

        // 5. Agent run event
        AgentRun run = activityHistoryService.startAgentRun(projectId, "LITERATURE_SEARCH", "{\"query\":\"LLM testing\"}", 3);
        activityHistoryService.logStep(run.getId(), "SEARCH_QUERY", 1, null, "{\"count\":15}", AgentStepStatus.COMPLETED, 250L, null);
        activityHistoryService.completeAgentRun(run.getId(), AgentRunStatus.COMPLETED, "{\"found\":15}", "Completed successfully", null);

        // Query timeline
        Page<HistoryEventResponse> timeline = activityHistoryService.getProjectTimeline(owner.getId(), projectId, PageRequest.of(0, 50));

        assertThat(timeline).isNotNull();
        assertThat(timeline.getTotalElements()).isGreaterThanOrEqualTo(5);

        // Verify order: newest first
        for (int i = 0; i < timeline.getContent().size() - 1; i++) {
            Instant t1 = timeline.getContent().get(i).timestamp();
            Instant t2 = timeline.getContent().get(i + 1).timestamp();
            if (t1 != null && t2 != null) {
                assertThat(t1).isAfterOrEqualTo(t2);
            }
        }
    }

    @Test
    @DisplayName("getProjectTimeline hỗ trợ phân trang và Pageable.unpaged()")
    void testTimelinePagination() {
        // Unpaged query
        Page<HistoryEventResponse> unpaged = activityHistoryService.getProjectTimeline(owner.getId(), projectId, Pageable.unpaged());
        assertThat(unpaged).isNotNull();
        assertThat(unpaged.getContent()).isNotEmpty();

        // Paged query
        Page<HistoryEventResponse> page0 = activityHistoryService.getProjectTimeline(owner.getId(), projectId, PageRequest.of(0, 1));
        assertThat(page0.getContent()).hasSize(1);
        assertThat(page0.getTotalElements()).isGreaterThanOrEqualTo(1);

        // Out of bounds page
        Page<HistoryEventResponse> outOfBounds = activityHistoryService.getProjectTimeline(owner.getId(), projectId, PageRequest.of(100, 10));
        assertThat(outOfBounds.getContent()).isEmpty();
        assertThat(outOfBounds.getTotalElements()).isEqualTo(page0.getTotalElements());
    }

    @Test
    @DisplayName("getProjectTimeline và getAgentRuns ném ResourceNotFoundException khi bị truy cập trái phép (IDOR)")
    void testIdorProtection() {
        assertThatThrownBy(() -> activityHistoryService.getProjectTimeline(stranger.getId(), projectId, PageRequest.of(0, 10)))
                .isInstanceOf(ResourceNotFoundException.class);

        assertThatThrownBy(() -> activityHistoryService.getAgentRuns(stranger.getId(), projectId, PageRequest.of(0, 10)))
                .isInstanceOf(ResourceNotFoundException.class);

        assertThatThrownBy(() -> activityHistoryService.getAgentRunDetail(stranger.getId(), projectId, UUID.randomUUID()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("startAgentRun, logStep, completeAgentRun theo dõi đúng chu trình sống và các bước của Agent")
    void testAgentRunLifecycle() {
        // Start run
        AgentRun run = activityHistoryService.startAgentRun(projectId, "PAPER_EXTRACTION", "{\"doi\":\"10.1234/test\"}", 4);
        assertThat(run).isNotNull();
        assertThat(run.getStatus()).isEqualTo(AgentRunStatus.RUNNING);
        assertThat(run.getWorkflowType()).isEqualTo("PAPER_EXTRACTION");
        assertThat(run.getMaxIterations()).isEqualTo(4);

        // Log step 1
        AgentStepLog step1 = activityHistoryService.logStep(run.getId(), "DOWNLOAD_PDF", 1, null, "{\"pages\":10}", AgentStepStatus.COMPLETED, 300L, null);
        assertThat(step1.getStepName()).isEqualTo("DOWNLOAD_PDF");
        assertThat(step1.getStepOrder()).isEqualTo(1);
        assertThat(step1.getStatus()).isEqualTo(AgentStepStatus.COMPLETED);

        // Log step 2 (failure scenario)
        AgentStepLog step2 = activityHistoryService.logStep(run.getId(), "EXTRACT_FINDINGS", 2, "{\"pages\":10}", null, AgentStepStatus.FAILED, 150L, "Out of tokens");
        assertThat(step2.getStatus()).isEqualTo(AgentStepStatus.FAILED);
        assertThat(step2.getErrorMessage()).isEqualTo("Out of tokens");

        // Complete run as FAILED
        AgentRun completedRun = activityHistoryService.completeAgentRun(run.getId(), AgentRunStatus.FAILED, null, "Token limit exceeded", "Failed at step 2");
        assertThat(completedRun.getStatus()).isEqualTo(AgentRunStatus.FAILED);
        assertThat(completedRun.getCompletedAt()).isNotNull();
        assertThat(completedRun.getStopReason()).isEqualTo("Token limit exceeded");

        // Retrieve detail
        AgentRunDetailResponse detail = activityHistoryService.getAgentRunDetail(owner.getId(), projectId, run.getId());
        assertThat(detail.id()).isEqualTo(run.getId());
        assertThat(detail.status()).isEqualTo(AgentRunStatus.FAILED);
        assertThat(detail.currentStep()).isEqualTo("EXTRACT_FINDINGS");
        assertThat(detail.steps()).hasSize(2);
        assertThat(detail.steps().get(0).stepOrder()).isEqualTo(1);
        assertThat(detail.steps().get(1).stepOrder()).isEqualTo(2);

        // Retrieve runs list
        Page<AgentRunDetailResponse> runsPage = activityHistoryService.getAgentRuns(owner.getId(), projectId, PageRequest.of(0, 10));
        assertThat(runsPage.getContent()).hasSize(1);
        assertThat(runsPage.getContent().get(0).id()).isEqualTo(run.getId());
        assertThat(runsPage.getContent().get(0).steps()).hasSize(2);
    }

    @Test
    @DisplayName("getAgentRunDetail ném ApiException khi không tìm thấy runId trong project")
    void testGetAgentRunDetailNotFound() {
        UUID fakeRunId = UUID.randomUUID();
        assertThatThrownBy(() -> activityHistoryService.getAgentRunDetail(owner.getId(), projectId, fakeRunId))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    ApiException apiEx = (ApiException) e;
                    assertThat(apiEx.getErrorCode()).isEqualTo(ErrorCode.RESOURCE_NOT_FOUND);
                });
    }
}
