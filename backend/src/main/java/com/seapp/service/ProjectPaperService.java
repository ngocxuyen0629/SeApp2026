package com.seapp.service;

import com.seapp.dto.AddPaperRequest;
import com.seapp.dto.ProjectPaperResponse;
import com.seapp.dto.UpdateProjectPaperRequest;
import com.seapp.entity.Paper;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchProject;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchProjectRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

@Service
public class ProjectPaperService {

    private final ProjectPaperRepository projectPaperRepository;
    private final PaperRepository paperRepository;
    private final ResearchProjectRepository projectRepository;
    private final PaperService paperService;

    public ProjectPaperService(ProjectPaperRepository projectPaperRepository,
                              PaperRepository paperRepository,
                              ResearchProjectRepository projectRepository,
                              PaperService paperService) {
        this.projectPaperRepository = projectPaperRepository;
        this.paperRepository = paperRepository;
        this.projectRepository = projectRepository;
        this.paperService = paperService;
    }

    @Transactional
    public ProjectPaperResponse add(UUID projectId, AddPaperRequest req) {
        ResearchProject project = projectRepository.findById(projectId)
                .orElseThrow(() -> new IllegalArgumentException("Project not found: " + projectId));
        Paper paper = paperRepository.findById(req.paperId())
                .orElseThrow(() -> new IllegalArgumentException("Paper not found: " + req.paperId()));

        ProjectPaper existing = projectPaperRepository.findByProjectIdAndPaperId(projectId, paper.getId()).orElse(null);
        if (existing != null) {
            return toResponse(existing);
        }
        ProjectPaper pp = new ProjectPaper();
        pp.setProject(project);
        pp.setPaper(paper);
        pp = projectPaperRepository.save(pp);
        return toResponse(pp);
    }

    @Transactional
    public void remove(UUID projectId, UUID paperId) {
        ProjectPaper pp = projectPaperRepository.findByProjectIdAndPaperId(projectId, paperId)
                .orElseThrow(() -> new IllegalArgumentException("Project paper not found"));
        projectPaperRepository.delete(pp);
    }

    @Transactional(readOnly = true)
    public List<ProjectPaperResponse> list(UUID projectId) {
        return projectPaperRepository.findByProjectId(projectId).stream()
                .map(this::toResponse)
                .collect(Collectors.toList());
    }

    @Transactional
    public ProjectPaperResponse update(UUID projectId, UUID paperId, UpdateProjectPaperRequest req) {
        ProjectPaper pp = projectPaperRepository.findByProjectIdAndPaperId(projectId, paperId)
                .orElseThrow(() -> new IllegalArgumentException("Project paper not found"));
        if (req.relevanceStatus() != null) pp.setRelevanceStatus(req.relevanceStatus());
        if (req.readingStatus() != null) pp.setReadingStatus(req.readingStatus());
        if (req.userNote() != null) pp.setUserNote(req.userNote());
        pp = projectPaperRepository.save(pp);
        return toResponse(pp);
    }

    private ProjectPaperResponse toResponse(ProjectPaper pp) {
        return new ProjectPaperResponse(
                pp.getId(),
                pp.getProject().getId(),
                paperService.toResponse(pp.getPaper()),
                pp.getRelevanceStatus(),
                pp.getReadingStatus(),
                pp.getRelevanceScore(),
                pp.getUserNote(),
                pp.getAddedAt(),
                pp.getReviewedAt()
        );
    }
}