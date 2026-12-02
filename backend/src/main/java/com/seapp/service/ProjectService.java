package com.seapp.service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.dto.project.ProjectResponse;
import com.seapp.dto.project.ProjectSummaryResponse;
import com.seapp.dto.project.UpdateProjectRequest;
import com.seapp.entity.ResearchJourneyStage;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.JourneyStatus;
import com.seapp.enums.ProjectStatus;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.mapper.ProjectMapper;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchJourneyStageRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

@Slf4j
@Service
@RequiredArgsConstructor
@Transactional
public class ProjectService {

    private final ResearchProjectRepository projectRepository;
    private final ResearchJourneyStageRepository journeyStageRepository;
    private final ProjectPaperRepository projectPaperRepository;
    private final ResearchGapRepository researchGapRepository;
    private final UserRepository userRepository;
    private final ProjectAccessService projectAccessService;
    private final ProjectMapper projectMapper;

    /**
     * Tạo mới một dự án nghiên cứu và tự động khởi tạo 6 giai đoạn tiến trình.
     */
    public ProjectResponse createProject(UUID userId, CreateProjectRequest req) {
        User user = userRepository.findById(userId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy người dùng: " + userId));

        ResearchProject project = ResearchProject.builder()
                .user(user)
                .title(req.title().trim())
                .titleLocked(Boolean.TRUE.equals(req.customTitle()))
                .originalIdea(req.originalIdea().trim())
                .domain(req.domain() != null ? req.domain().trim() : null)
                .currentStage(JourneyStage.IDEA_CLARIFICATION)
                .status(ProjectStatus.ACTIVE)
                .createdAt(Instant.now())
                .updatedAt(Instant.now())
                .build();

        ResearchProject savedProject = projectRepository.save(project);
        List<ResearchJourneyStage> stages = initializeStagesForProject(savedProject);

        log.info("User {} created research project '{}' ({})", userId, savedProject.getTitle(), savedProject.getId());
        return projectMapper.toProjectResponse(savedProject, stages, 0, 0);
    }

    /**
     * Lấy danh sách các dự án của người dùng hiện tại (sắp xếp giảm dần theo ngày tạo).
     */
    @Transactional(readOnly = true)
    public List<ProjectSummaryResponse> getMyProjects(UUID userId) {
        List<ResearchProject> projects = projectRepository.findByUserIdOrderByCreatedAtDesc(userId);

        return projects.stream().map(p -> {
            List<ResearchJourneyStage> stages = journeyStageRepository.findByProjectId(p.getId());
            if (stages.isEmpty()) {
                stages = initializeStagesForProject(p);
            }
            int paperCount = projectPaperRepository.countByProjectId(p.getId());
            int gapCount = researchGapRepository.countByProjectId(p.getId());
            return projectMapper.toProjectSummaryResponse(p, stages, paperCount, gapCount);
        }).toList();
    }

    /**
     * Lấy chi tiết thông tin dự án, tiến độ các stage và số lượng bài báo / khoảng trống.
     * Sử dụng ProjectAccessService.requireOwned để đảm bảo an toàn truy cập (chống IDOR).
     */
    @Transactional(readOnly = true)
    public ProjectResponse getProjectDetail(UUID userId, UUID projectId) {
        ResearchProject project = projectAccessService.requireOwned(userId, projectId);

        List<ResearchJourneyStage> stages = journeyStageRepository.findByProjectId(projectId);
        if (stages.isEmpty()) {
            stages = initializeStagesForProject(project);
        }
        int paperCount = projectPaperRepository.countByProjectId(projectId);
        int gapCount = researchGapRepository.countByProjectId(projectId);

        return projectMapper.toProjectResponse(project, stages, paperCount, gapCount);
    }

    /**
     * Cập nhật thông tin dự án (tiêu đề, ý tưởng, lĩnh vực, trạng thái, stage hiện tại).
     */
    public ProjectResponse updateProject(UUID userId, UUID projectId, UpdateProjectRequest req) {
        ResearchProject project = projectAccessService.requireOwned(userId, projectId);

        if (req.title() != null && !req.title().isBlank()) {
            project.setTitle(req.title().trim());
            project.setTitleLocked(true);
        }
        if (req.originalIdea() != null && !req.originalIdea().isBlank()) {
            project.setOriginalIdea(req.originalIdea().trim());
        }
        if (req.domain() != null) {
            project.setDomain(req.domain().trim());
        }
        if (req.currentStage() != null) {
            project.setCurrentStage(req.currentStage());
        }
        if (req.status() != null) {
            project.setStatus(req.status());
        }
        project.setUpdatedAt(Instant.now());

        ResearchProject updated = projectRepository.save(project);
        List<ResearchJourneyStage> stages = journeyStageRepository.findByProjectId(projectId);
        int paperCount = projectPaperRepository.countByProjectId(projectId);
        int gapCount = researchGapRepository.countByProjectId(projectId);

        log.info("User {} updated project {}", userId, projectId);
        return projectMapper.toProjectResponse(updated, stages, paperCount, gapCount);
    }

    /**
     * Cập nhật trạng thái một giai đoạn nghiên cứu trong hành trình.
     */
    public ProjectResponse updateStageStatus(UUID userId, UUID projectId, JourneyStage stage, JourneyStatus status) {
        return updateStageStatus(userId, projectId, stage, status, null);
    }

    /**
     * Cập nhật trạng thái kèm ghi chú hoàn thành một giai đoạn nghiên cứu trong hành trình.
     */
    public ProjectResponse updateStageStatus(UUID userId, UUID projectId, JourneyStage stage, JourneyStatus status, String completionNote) {
        ResearchProject project = projectAccessService.requireOwned(userId, projectId);

        ResearchJourneyStage journeyStage = journeyStageRepository.findByProjectIdAndStage(projectId, stage)
                .orElseGet(() -> ResearchJourneyStage.builder()
                        .project(project)
                        .stage(stage)
                        .status(JourneyStatus.NOT_STARTED)
                        .build());

        journeyStage.setStatus(status);
        if (completionNote != null) {
            journeyStage.setCompletionNote(completionNote);
        }

        Instant now = Instant.now();
        if (status == JourneyStatus.IN_PROGRESS && journeyStage.getStartedAt() == null) {
            journeyStage.setStartedAt(now);
        } else if (status == JourneyStatus.COMPLETED) {
            if (journeyStage.getStartedAt() == null) {
                journeyStage.setStartedAt(now);
            }
            journeyStage.setCompletedAt(now);
        }
        journeyStage.setUpdatedAt(now);
        journeyStageRepository.save(journeyStage);

        // Nếu bước đang tiến hành hoặc đã hoàn thành, có thể đồng bộ currentStage của project
        if (status == JourneyStatus.IN_PROGRESS) {
            project.setCurrentStage(stage);
        }
        project.setUpdatedAt(now);
        projectRepository.save(project);

        List<ResearchJourneyStage> stages = journeyStageRepository.findByProjectId(projectId);
        int paperCount = projectPaperRepository.countByProjectId(projectId);
        int gapCount = researchGapRepository.countByProjectId(projectId);

        log.info("Project {} updated stage {} to status {}", projectId, stage, status);
        return projectMapper.toProjectResponse(project, stages, paperCount, gapCount);
    }

    /**
     * Xóa dự án nghiên cứu và dọn dẹp các stages liên quan.
     */
    public void deleteProject(UUID userId, UUID projectId) {
        ResearchProject project = projectAccessService.requireOwned(userId, projectId);
        List<ResearchJourneyStage> stages = journeyStageRepository.findByProjectId(projectId);
        if (!stages.isEmpty()) {
            journeyStageRepository.deleteAll(stages);
            journeyStageRepository.flush();
        }
        projectRepository.delete(project);
        projectRepository.flush();
        log.info("User {} deleted project {}", userId, projectId);
    }

    /**
     * Khởi tạo 6 giai đoạn chuẩn cho dự án. Giai đoạn đầu tiên là IN_PROGRESS, các giai đoạn sau là NOT_STARTED.
     */
    private List<ResearchJourneyStage> initializeStagesForProject(ResearchProject project) {
        List<ResearchJourneyStage> created = new ArrayList<>();
        Instant now = Instant.now();

        for (JourneyStage stage : JourneyStage.values()) {
            boolean isFirst = (stage == JourneyStage.IDEA_CLARIFICATION);
            ResearchJourneyStage js = ResearchJourneyStage.builder()
                    .project(project)
                    .stage(stage)
                    .status(isFirst ? JourneyStatus.IN_PROGRESS : JourneyStatus.NOT_STARTED)
                    .startedAt(isFirst ? now : null)
                    .completedAt(null)
                    .build();
            created.add(journeyStageRepository.save(js));
        }

        return created;
    }
}
