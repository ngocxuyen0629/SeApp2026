package com.seapp.service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.workflow.AdvanceStageRequest;
import com.seapp.dto.workflow.JourneyProgressResponse;
import com.seapp.dto.workflow.StageProgressDto;
import com.seapp.entity.ResearchJourneyStage;
import com.seapp.entity.ResearchProject;
import com.seapp.enums.DirectionStatus;
import com.seapp.enums.ExtractionStatus;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.JourneyStatus;
import com.seapp.enums.ProjectStatus;
import com.seapp.enums.RelevanceStatus;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.repository.PaperAnalysisRepository;
import com.seapp.repository.ProblemProfileRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchJourneyStageRepository;
import com.seapp.repository.ResearchProjectRepository;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;

@Slf4j
@Service
@RequiredArgsConstructor
public class WorkflowEngineService {

    private final ResearchProjectRepository projectRepository;
    private final ProjectAccessService projectAccessService;
    private final ResearchJourneyStageRepository journeyStageRepository;
    private final ProblemProfileRepository problemProfileRepository;
    private final ProjectPaperRepository projectPaperRepository;
    private final PaperAnalysisRepository paperAnalysisRepository;
    private final ResearchGapRepository researchGapRepository;
    private final ResearchDirectionRepository researchDirectionRepository;
    @PersistenceContext
    private EntityManager entityManager;

    public record GuardCheckResult(boolean isPassed, String message) {
        public static GuardCheckResult pass() {
            return new GuardCheckResult(true, null);
        }
        public static GuardCheckResult fail(String message) {
            return new GuardCheckResult(false, message);
        }
    }

    /**
     * Lấy tiến trình tổng thể của hành trình nghiên cứu 6 chặng.
     */
    @Transactional(readOnly = true)
    public JourneyProgressResponse getJourneyProgress(UUID userId, UUID projectId) {
        ResearchProject project = projectAccessService.requireOwned(userId, projectId);

        List<ResearchJourneyStage> stages = journeyStageRepository.findByProjectId(projectId);
        Map<JourneyStage, ResearchJourneyStage> stageMap = stages.stream()
                .collect(Collectors.toMap(ResearchJourneyStage::getStage, s -> s, (s1, s2) -> s1));

        List<StageProgressDto> stageDtos = new ArrayList<>();
        int completedCount = 0;
        boolean previousCompleted = true;

        for (JourneyStage stage : JourneyStage.values()) {
            ResearchJourneyStage s = stageMap.get(stage);
            JourneyStatus status = (s != null)
                    ? s.getStatus()
                    : (stage == JourneyStage.IDEA_CLARIFICATION ? JourneyStatus.IN_PROGRESS : JourneyStatus.NOT_STARTED);
            Instant startedAt = (s != null) ? s.getStartedAt() : null;
            Instant completedAt = (s != null) ? s.getCompletedAt() : null;
            String note = (s != null) ? s.getCompletionNote() : null;

            boolean isUnlocked = (stage.ordinal() == 0)
                    || previousCompleted
                    || status == JourneyStatus.IN_PROGRESS
                    || status == JourneyStatus.COMPLETED;

            GuardCheckResult guard = evaluateGuard(projectId, stage, null);
            boolean canComplete = isUnlocked && status == JourneyStatus.IN_PROGRESS && guard.isPassed();

            if (status == JourneyStatus.COMPLETED) {
                completedCount++;
                previousCompleted = true;
            } else {
                previousCompleted = false;
            }

            stageDtos.add(new StageProgressDto(
                    stage,
                    status,
                    note,
                    startedAt,
                    completedAt,
                    isUnlocked,
                    canComplete,
                    guard.isPassed() ? null : guard.message()
            ));
        }

        int overallProgressPercentage = (int) Math.round((completedCount * 100.0) / JourneyStage.values().length);
        JourneyStage currentStage = project.getCurrentStage() != null ? project.getCurrentStage() : JourneyStage.IDEA_CLARIFICATION;
        String nextActionHint = resolveActionHint(currentStage, completedCount == JourneyStage.values().length);

        return new JourneyProgressResponse(
                currentStage,
                overallProgressPercentage,
                stageDtos,
                nextActionHint
        );
    }

    /**
     * Chuyển thủ công chặng nghiên cứu sang COMPLETED và mở chặng tiếp theo.
     */
    @Transactional
    public JourneyProgressResponse advanceStage(UUID userId, UUID projectId, AdvanceStageRequest req) {
        ResearchProject project = projectAccessService.requireOwned(userId, projectId);
        if (req.stage() == JourneyStage.IDEA_CLARIFICATION) entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);

        ResearchJourneyStage currentStageEntity = journeyStageRepository.findByProjectIdAndStage(projectId, req.stage())
                .orElseThrow(() -> new ApiException(ErrorCode.RESOURCE_NOT_FOUND, "Không tìm thấy chặng nghiên cứu: " + req.stage(), HttpStatus.NOT_FOUND));

        if (currentStageEntity.getStatus() == JourneyStatus.COMPLETED) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Chặng " + req.stage().name() + " đã được hoàn thành trước đó.");
        }

        if (currentStageEntity.getStatus() != JourneyStatus.IN_PROGRESS) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Chặng " + req.stage().name() + " hiện chưa được kích hoạt để có thể hoàn thành.");
        }

        GuardCheckResult guard = evaluateGuard(projectId, req.stage(), req.completionNote());
        if (!guard.isPassed()) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, guard.message());
        }

        // Hoàn thành stage hiện tại
        currentStageEntity.setStatus(JourneyStatus.COMPLETED);
        currentStageEntity.setCompletedAt(Instant.now());
        if (req.completionNote() != null && !req.completionNote().isBlank()) {
            currentStageEntity.setCompletionNote(req.completionNote());
        }
        journeyStageRepository.save(currentStageEntity);

        // Kích hoạt chặng kế tiếp nếu có
        int nextIndex = req.stage().ordinal() + 1;
        if (nextIndex < JourneyStage.values().length) {
            JourneyStage nextStage = JourneyStage.values()[nextIndex];
            ResearchJourneyStage nextStageEntity = journeyStageRepository.findByProjectIdAndStage(projectId, nextStage)
                    .orElseGet(() -> ResearchJourneyStage.builder()
                            .project(project)
                            .stage(nextStage)
                            .status(JourneyStatus.NOT_STARTED)
                            .build());

            if (nextStageEntity.getStatus() == JourneyStatus.NOT_STARTED) {
                nextStageEntity.setStatus(JourneyStatus.IN_PROGRESS);
                nextStageEntity.setStartedAt(Instant.now());
                journeyStageRepository.save(nextStageEntity);
            }
            project.setCurrentStage(nextStage);
        } else {
            project.setCurrentStage(req.stage());
            project.setStatus(ProjectStatus.COMPLETED);
        }
        projectRepository.save(project);

        return getJourneyProgress(userId, projectId);
    }

    /**
     * Hook tự động chuyển chặng khi điều kiện Guard đã được thỏa mãn từ các tác vụ khác.
     */
    @Transactional
    public boolean autoAdvanceIfEligible(UUID projectId, JourneyStage stage) {
        Optional<ResearchProject> projectOpt = projectRepository.findById(projectId);
        if (projectOpt.isEmpty()) {
            return false;
        }
        ResearchProject project = projectOpt.get();
        if (stage == JourneyStage.IDEA_CLARIFICATION) entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);

        Optional<ResearchJourneyStage> stageOpt = journeyStageRepository.findByProjectIdAndStage(projectId, stage);
        if (stageOpt.isEmpty()) {
            return false;
        }

        ResearchJourneyStage stageEntity = stageOpt.get();
        if (stageEntity.getStatus() != JourneyStatus.IN_PROGRESS) {
            return false;
        }

        GuardCheckResult guard = evaluateGuard(projectId, stage, null);
        if (!guard.isPassed()) {
            return false;
        }

        stageEntity.setStatus(JourneyStatus.COMPLETED);
        stageEntity.setCompletedAt(Instant.now());
        if (stageEntity.getCompletionNote() == null) {
            stageEntity.setCompletionNote("Tự động hoàn thành sau khi hoàn tất các điều kiện.");
        }
        journeyStageRepository.save(stageEntity);

        int nextIndex = stage.ordinal() + 1;
        if (nextIndex < JourneyStage.values().length) {
            JourneyStage nextStage = JourneyStage.values()[nextIndex];
            ResearchJourneyStage nextStageEntity = journeyStageRepository.findByProjectIdAndStage(projectId, nextStage)
                    .orElseGet(() -> ResearchJourneyStage.builder()
                            .project(project)
                            .stage(nextStage)
                            .status(JourneyStatus.NOT_STARTED)
                            .build());

            if (nextStageEntity.getStatus() == JourneyStatus.NOT_STARTED) {
                nextStageEntity.setStatus(JourneyStatus.IN_PROGRESS);
                nextStageEntity.setStartedAt(Instant.now());
                journeyStageRepository.save(nextStageEntity);
            }
            project.setCurrentStage(nextStage);
        } else {
            project.setStatus(ProjectStatus.COMPLETED);
        }
        projectRepository.save(project);

        log.info("Auto advanced project {} stage {} to COMPLETED", projectId, stage);
        return true;
    }

    /**
     * Kiểm tra điều kiện chuyển chặng (Guard rules).
     */
    public GuardCheckResult evaluateGuard(UUID projectId, JourneyStage stage, String completionNote) {
        return switch (stage) {
            case IDEA_CLARIFICATION -> {
                boolean hasProfile = problemProfileRepository.existsByProjectId(projectId);
                boolean userConfirmed = completionNote != null && !completionNote.isBlank();
                if (hasProfile || userConfirmed) {
                    yield GuardCheckResult.pass();
                }
                yield GuardCheckResult.fail("Chặng IDEA_CLARIFICATION yêu cầu có ít nhất 1 Problem Profile hoặc được người dùng xác nhận hoàn thành.");
            }
            case LITERATURE_DISCOVERY -> {
                boolean hasSelectedPaper = projectPaperRepository.existsByProjectIdAndRelevanceStatus(projectId, RelevanceStatus.SELECTED);
                if (hasSelectedPaper) {
                    yield GuardCheckResult.pass();
                }
                yield GuardCheckResult.fail("Chặng LITERATURE_DISCOVERY yêu cầu có ít nhất 1 bài báo ở trạng thái SELECTED.");
            }
            case PAPER_ANALYSIS -> {
                boolean hasCompletedAnalysis = paperAnalysisRepository.existsByProjectIdAndExtractionStatus(projectId, ExtractionStatus.COMPLETED);
                if (hasCompletedAnalysis) {
                    yield GuardCheckResult.pass();
                }
                yield GuardCheckResult.fail("Chặng PAPER_ANALYSIS yêu cầu có ít nhất 1 bài báo đã hoàn thành phân tích ma trận dữ liệu (extraction_status = COMPLETED).");
            }
            case GAP_DISCOVERY -> {
                boolean hasGaps = researchGapRepository.existsByProjectId(projectId);
                if (hasGaps) {
                    yield GuardCheckResult.pass();
                }
                yield GuardCheckResult.fail("Chặng GAP_DISCOVERY yêu cầu có ít nhất 1 khoảng trống nghiên cứu (Research Gap).");
            }
            case GAP_VERIFICATION -> {
                boolean hasGaps = researchGapRepository.existsByProjectId(projectId);
                boolean hasReviewedGap = researchGapRepository.existsByProjectIdAndReviewedAtIsNotNull(projectId);
                boolean hasVerifiedGap = researchGapRepository.existsByProjectIdAndVerificationStatusIn(
                        projectId,
                        List.of(
                                GapVerificationStatus.EVIDENCE_SUPPORTED,
                                GapVerificationStatus.UNSUPPORTED,
                                GapVerificationStatus.CONTRADICTED,
                                GapVerificationStatus.NEEDS_REVIEW
                        )
                );
                boolean userEvaluated = completionNote != null && !completionNote.isBlank();
                if ((hasGaps && (hasReviewedGap || hasVerifiedGap)) || userEvaluated) {
                    yield GuardCheckResult.pass();
                }
                yield GuardCheckResult.fail("Chặng GAP_VERIFICATION yêu cầu các khoảng trống nghiên cứu phải được kiểm chứng hoặc người dùng xác nhận đánh giá.");
            }
            case DIRECTION_SELECTION -> {
                boolean hasSelectedDirection = researchDirectionRepository.existsByProjectIdAndSelectionStatus(projectId, DirectionStatus.SELECTED);
                if (hasSelectedDirection) {
                    yield GuardCheckResult.pass();
                }
                yield GuardCheckResult.fail("Chặng DIRECTION_SELECTION yêu cầu có ít nhất 1 hướng nghiên cứu ở trạng thái SELECTED.");
            }
        };
    }

    private String resolveActionHint(JourneyStage currentStage, boolean allCompleted) {
        if (allCompleted) {
            return "Hành trình nghiên cứu đã hoàn tất. Bạn có thể xuất báo cáo tổng quan hoặc tiến hành các bước triển khai kế tiếp.";
        }
        return switch (currentStage) {
            case IDEA_CLARIFICATION -> "Hãy hoàn thiện Problem Profile hoặc bổ sung thông tin ý tưởng nghiên cứu của bạn.";
            case LITERATURE_DISCOVERY -> "Tìm kiếm và chọn (SELECTED) ít nhất 1 bài báo liên quan để làm cơ sở phân tích.";
            case PAPER_ANALYSIS -> "Trích xuất ma trận thông tin và phân tích chuyên sâu các bài báo đã chọn (COMPLETED).";
            case GAP_DISCOVERY -> "Tổng hợp và ghi nhận ít nhất 1 khoảng trống nghiên cứu (Research Gap) từ phân tích dữ liệu.";
            case GAP_VERIFICATION -> "Kiểm chứng và đối chiếu bằng chứng cho các khoảng trống nghiên cứu đã phát hiện.";
            case DIRECTION_SELECTION -> "Lựa chọn (SELECTED) hướng nghiên cứu tiềm năng nhất để kết thúc hành trình định hướng.";
        };
    }
}
