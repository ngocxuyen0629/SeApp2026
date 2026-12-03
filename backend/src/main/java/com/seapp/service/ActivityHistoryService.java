package com.seapp.service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageImpl;
import org.springframework.data.domain.Pageable;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.history.AgentRunDetailResponse;
import com.seapp.dto.history.AgentStepLogDto;
import com.seapp.dto.history.HistoryEventResponse;
import com.seapp.entity.AgentRun;
import com.seapp.entity.AgentStepLog;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchJourneyStage;
import com.seapp.entity.ResearchProject;
import com.seapp.enums.AgentRunStatus;
import com.seapp.enums.AgentStepStatus;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.RelevanceStatus;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.repository.AgentRunRepository;
import com.seapp.repository.AgentStepLogRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchJourneyStageRepository;
import com.seapp.repository.ResearchProjectRepository;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class ActivityHistoryService {

    private final ResearchProjectRepository projectRepository;
    private final ProjectAccessService projectAccessService;
    private final ResearchJourneyStageRepository journeyStageRepository;
    private final ProjectPaperRepository projectPaperRepository;
    private final ResearchGapRepository researchGapRepository;
    private final ResearchDirectionRepository researchDirectionRepository;
    private final AgentRunRepository agentRunRepository;
    private final AgentStepLogRepository agentStepLogRepository;

    /**
     * Tổng hợp các sự kiện lịch sử (stage updates, paper selection, AI agent runs, gaps, directions)
     * sắp xếp theo timestamp giảm dần (mới nhất trước).
     */
    @Transactional(readOnly = true)
    public Page<HistoryEventResponse> getProjectTimeline(UUID userId, UUID projectId, Pageable pageable) {
        projectAccessService.requireOwned(userId, projectId);

        List<HistoryEventResponse> events = new ArrayList<>();

        // 1. Journey Stage events
        List<ResearchJourneyStage> stages = journeyStageRepository.findByProjectId(projectId);
        for (ResearchJourneyStage s : stages) {
            if (s.getStartedAt() != null) {
                events.add(new HistoryEventResponse(
                        UUID.nameUUIDFromBytes(("stage-started-" + s.getId()).getBytes()),
                        s.getStartedAt(),
                        "SYSTEM",
                        s.getStage(),
                        "Started: " + s.getStage().label(),
                        "Step \"" + s.getStage().label() + "\" started.",
                        Map.of("stage", s.getStage().name(), "status", s.getStatus().name())
                ));
            }
            if (s.getCompletedAt() != null) {
                String note = s.getCompletionNote() != null ? s.getCompletionNote() : ("Finished: " + s.getStage().label());
                events.add(new HistoryEventResponse(
                        UUID.nameUUIDFromBytes(("stage-completed-" + s.getId()).getBytes()),
                        s.getCompletedAt(),
                        "USER",
                        s.getStage(),
                        "Finished: " + s.getStage().label(),
                        note,
                        Map.of("stage", s.getStage().name(), "status", "COMPLETED")
                ));
            }
        }

        // 2. Paper events
        List<ProjectPaper> papers = projectPaperRepository.findAllByProject(projectId);
        for (ProjectPaper pp : papers) {
            Instant eventTime = pp.getReviewedAt() != null ? pp.getReviewedAt() : pp.getAddedAt();
            if (eventTime != null) {
                String paperTitle = pp.getPaper() != null ? pp.getPaper().getTitle() : "Paper ID " + pp.getId();
                String action = pp.getRelevanceStatus() == RelevanceStatus.SELECTED ? "Paper included" : "Paper updated";
                events.add(new HistoryEventResponse(
                        UUID.nameUUIDFromBytes(("paper-" + pp.getId()).getBytes()),
                        eventTime,
                        "USER",
                        JourneyStage.LITERATURE_DISCOVERY,
                        action,
                        paperTitle + " [" + pp.getRelevanceStatus().name() + "]",
                        Map.of(
                                "projectPaperId", pp.getId().toString(),
                                "relevanceStatus", pp.getRelevanceStatus().name()
                        )
                ));
            }
        }

        // 3. Research Gap events
        List<ResearchGap> gaps = researchGapRepository.findByProjectId(projectId);
        for (ResearchGap g : gaps) {
            Instant eventTime = g.getReviewedAt() != null ? g.getReviewedAt() : g.getCreatedAt();
            if (eventTime != null) {
                events.add(new HistoryEventResponse(
                        UUID.nameUUIDFromBytes(("gap-" + g.getId()).getBytes()),
                        eventTime,
                        "USER",
                        JourneyStage.GAP_DISCOVERY,
                        "Gap proposed: " + g.getTitle(),
                        g.getDescription() != null && g.getDescription().length() > 200
                                ? g.getDescription().substring(0, 200) + "..."
                                : (g.getDescription() != null ? g.getDescription() : ""),
                        Map.of(
                                "gapId", g.getId().toString(),
                                "verificationStatus", g.getVerificationStatus().name()
                        )
                ));
            }
        }

        // 4. Research Direction events
        List<ResearchDirection> directions = researchDirectionRepository.findByProjectId(projectId);
        for (ResearchDirection rd : directions) {
            Instant eventTime = rd.getSelectedAt() != null ? rd.getSelectedAt() : rd.getCreatedAt();
            if (eventTime != null) {
                events.add(new HistoryEventResponse(
                        UUID.nameUUIDFromBytes(("direction-" + rd.getId()).getBytes()),
                        eventTime,
                        "USER",
                        JourneyStage.DIRECTION_SELECTION,
                        "Direction: " + rd.getTitle(),
                        "Status: " + words(rd.getSelectionStatus().name()),
                        Map.of(
                                "directionId", rd.getId().toString(),
                                "selectionStatus", rd.getSelectionStatus().name()
                        )
                ));
            }
        }

        // 5. Agent Run events
        List<AgentRun> agentRuns = agentRunRepository.findByProjectId(projectId);
        for (AgentRun ar : agentRuns) {
            Instant eventTime = ar.getStartedAt() != null ? ar.getStartedAt() : ar.getCreatedAt();
            if (eventTime != null) {
                Map<String, Object> meta = new HashMap<>();
                meta.put("agentRunId", ar.getId().toString());
                meta.put("workflowType", ar.getWorkflowType());
                meta.put("status", ar.getStatus().name());
                meta.put("iterationCount", ar.getIterationCount());

                events.add(new HistoryEventResponse(
                        ar.getId(),
                        eventTime,
                        "AI",
                        mapWorkflowToStage(ar.getWorkflowType()),
                        "AI run: " + ar.getWorkflowType(),
                        "Status: " + words(ar.getStatus().name()) + (ar.getStopReason() != null ? " (" + ar.getStopReason() + ")" : ""),
                        meta
                ));
            }
        }

        // Sắp xếp giảm dần theo timestamp
        events.sort((a, b) -> {
            if (a.timestamp() == null && b.timestamp() == null) return 0;
            if (a.timestamp() == null) return 1;
            if (b.timestamp() == null) return -1;
            return b.timestamp().compareTo(a.timestamp());
        });

        // Phân trang
        if (pageable.isUnpaged()) {
            return new PageImpl<>(events, pageable, events.size());
        }
        int start = (int) pageable.getOffset();
        int end = Math.min(start + pageable.getPageSize(), events.size());
        List<HistoryEventResponse> pageContent = (start < events.size() && start <= end)
                ? events.subList(start, end)
                : Collections.emptyList();

        return new PageImpl<>(pageContent, pageable, events.size());
    }

    @Transactional(readOnly = true)
    public Page<AgentRunDetailResponse> getAgentRuns(UUID userId, UUID projectId, Pageable pageable) {
        projectAccessService.requireOwned(userId, projectId);

        Page<AgentRun> runs = agentRunRepository.findByProjectIdOrderByCreatedAtDesc(projectId, pageable);
        if (runs.isEmpty()) {
            return Page.empty(pageable);
        }

        List<UUID> runIds = runs.map(AgentRun::getId).toList();
        List<AgentStepLog> allSteps = agentStepLogRepository.findByAgentRunIdInOrderByStepOrderAsc(runIds);
        Map<UUID, List<AgentStepLogDto>> stepsByRunId = allSteps.stream()
                .collect(Collectors.groupingBy(
                        s -> s.getAgentRun().getId(),
                        Collectors.mapping(
                                s -> new AgentStepLogDto(
                                        s.getId(),
                                        s.getStepName(),
                                        s.getStepOrder(),
                                        s.getStatus(),
                                        s.getExecutionTimeMs(),
                                        s.getErrorMessage(),
                                        s.getStartedAt(),
                                        s.getCompletedAt()
                                ),
                                Collectors.toList()
                        )
                ));

        return runs.map(run -> mapToAgentRunDetailWithSteps(run, stepsByRunId.getOrDefault(run.getId(), Collections.emptyList())));
    }

    @Transactional(readOnly = true)
    public AgentRunDetailResponse getAgentRunDetail(UUID userId, UUID projectId, UUID runId) {
        projectAccessService.requireOwned(userId, projectId);

        AgentRun run = agentRunRepository.findByIdAndProjectId(runId, projectId)
                .orElseThrow(() -> new ApiException(ErrorCode.RESOURCE_NOT_FOUND, "Agent run not found.", HttpStatus.NOT_FOUND));

        return mapToAgentRunDetail(run);
    }

    @Transactional
    public AgentRun startAgentRun(UUID projectId, String workflowType, String inputRef, int maxIterations) {
        ResearchProject project = projectRepository.findById(projectId)
                .orElseThrow(() -> new ApiException(ErrorCode.RESOURCE_NOT_FOUND, "Project not found.", HttpStatus.NOT_FOUND));

        AgentRun run = AgentRun.builder()
                .project(project)
                .workflowType(workflowType)
                .status(AgentRunStatus.RUNNING)
                .iterationCount(0)
                .maxIterations(maxIterations > 0 ? maxIterations : 5)
                .inputReference(inputRef)
                .startedAt(Instant.now())
                .build();

        return agentRunRepository.save(run);
    }

    @Transactional
    public AgentStepLog logStep(UUID agentRunId, String stepName, int stepOrder, String inputRef, String outputRef,
                                AgentStepStatus status, Long executionTimeMs, String errorMessage) {
        AgentRun run = agentRunRepository.findById(agentRunId)
                .orElseThrow(() -> new ApiException(ErrorCode.RESOURCE_NOT_FOUND, "Agent run not found.", HttpStatus.NOT_FOUND));

        run.setCurrentStep(stepName);
        run.setIterationCount(Math.max(run.getIterationCount(), stepOrder));
        agentRunRepository.save(run);

        Instant now = Instant.now();
        AgentStepLog log = AgentStepLog.builder()
                .agentRun(run)
                .stepName(stepName)
                .stepOrder(stepOrder)
                .inputReference(inputRef)
                .outputReference(outputRef)
                .status(status != null ? status : AgentStepStatus.COMPLETED)
                .executionTimeMs(executionTimeMs)
                .errorMessage(errorMessage)
                .startedAt(now)
                .completedAt(status == AgentStepStatus.COMPLETED || status == AgentStepStatus.FAILED ? now : null)
                .build();

        return agentStepLogRepository.save(log);
    }

    @Transactional
    public AgentRun completeAgentRun(UUID agentRunId, AgentRunStatus status, String outputRef, String stopReason, String errorSummary) {
        AgentRun run = agentRunRepository.findById(agentRunId)
                .orElseThrow(() -> new ApiException(ErrorCode.RESOURCE_NOT_FOUND, "Agent run not found.", HttpStatus.NOT_FOUND));

        run.setStatus(status != null ? status : AgentRunStatus.COMPLETED);
        run.setOutputReference(outputRef);
        run.setStopReason(stopReason);
        run.setErrorSummary(errorSummary);
        run.setCompletedAt(Instant.now());

        return agentRunRepository.save(run);
    }

    private AgentRunDetailResponse mapToAgentRunDetail(AgentRun run) {
        List<AgentStepLog> stepLogs = agentStepLogRepository.findByAgentRunIdOrderByStepOrderAsc(run.getId());
        List<AgentStepLogDto> stepDtos = stepLogs.stream()
                .map(s -> new AgentStepLogDto(
                        s.getId(),
                        s.getStepName(),
                        s.getStepOrder(),
                        s.getStatus(),
                        s.getExecutionTimeMs(),
                        s.getErrorMessage(),
                        s.getStartedAt(),
                        s.getCompletedAt()
                ))
                .toList();

        return mapToAgentRunDetailWithSteps(run, stepDtos);
    }

    private AgentRunDetailResponse mapToAgentRunDetailWithSteps(AgentRun run, List<AgentStepLogDto> stepDtos) {
        return new AgentRunDetailResponse(
                run.getId(),
                run.getProject().getId(),
                run.getWorkflowType(),
                run.getCurrentStep(),
                run.getStatus(),
                run.getIterationCount(),
                run.getMaxIterations(),
                run.getInputReference(),
                run.getOutputReference(),
                run.getStopReason(),
                run.getErrorSummary(),
                run.getStartedAt(),
                run.getCompletedAt(),
                run.getCreatedAt(),
                stepDtos
        );
    }

    private JourneyStage mapWorkflowToStage(String workflowType) {
        if (workflowType == null) return JourneyStage.IDEA_CLARIFICATION;
        String lower = workflowType.toLowerCase();
        if (lower.contains("paper") || lower.contains("literature") || lower.contains("search")) {
            return JourneyStage.LITERATURE_DISCOVERY;
        } else if (lower.contains("analysis") || lower.contains("extract") || lower.contains("matrix")) {
            return JourneyStage.PAPER_ANALYSIS;
        } else if (lower.contains("gap") && lower.contains("verify")) {
            return JourneyStage.GAP_VERIFICATION;
        } else if (lower.contains("gap")) {
            return JourneyStage.GAP_DISCOVERY;
        } else if (lower.contains("direction")) {
            return JourneyStage.DIRECTION_SELECTION;
        }
        return JourneyStage.IDEA_CLARIFICATION;
    }

    /** Status code as lower-case words for people, e.g. NEEDS_REVIEW -> "needs review". */
    private static String words(String code) {
        return code.toLowerCase(java.util.Locale.ROOT).replace('_', ' ');
    }
}
