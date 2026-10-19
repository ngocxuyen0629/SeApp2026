package com.seapp.controller;

import com.seapp.dto.AddPaperRequest;
import com.seapp.dto.ApiResponse;
import com.seapp.dto.PaperResponse;
import com.seapp.dto.ProjectPaperResponse;
import com.seapp.dto.UpdateProjectPaperRequest;
import com.seapp.entity.Paper;
import com.seapp.service.PaperService;
import com.seapp.service.ProjectPaperService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api")
public class PaperController {

    private final PaperService paperService;
    private final ProjectPaperService projectPaperService;

    public PaperController(PaperService paperService, ProjectPaperService projectPaperService) {
        this.paperService = paperService;
        this.projectPaperService = projectPaperService;
    }

    @GetMapping("/papers/{id}")
    public ResponseEntity<ApiResponse<PaperResponse>> getPaper(@PathVariable UUID id) {
        Paper p = paperService.getById(id);
        return ApiResponse.success(paperService.toResponse(p));
    }

    @GetMapping("/projects/{projectId}/papers")
    public ResponseEntity<ApiResponse<List<ProjectPaperResponse>>> listProjectPapers(@PathVariable UUID projectId) {
        return ApiResponse.success(projectPaperService.list(projectId));
    }

    @PostMapping("/projects/{projectId}/papers")
    public ResponseEntity<ApiResponse<ProjectPaperResponse>> addPaper(
            @PathVariable UUID projectId,
            @Valid @RequestBody AddPaperRequest req) {
        return ApiResponse.created(projectPaperService.add(projectId, req));
    }

    @PatchMapping("/projects/{projectId}/papers/{paperId}")
    public ResponseEntity<ApiResponse<ProjectPaperResponse>> updateProjectPaper(
            @PathVariable UUID projectId,
            @PathVariable UUID paperId,
            @RequestBody UpdateProjectPaperRequest req) {
        return ApiResponse.success(projectPaperService.update(projectId, paperId, req));
    }

    @DeleteMapping("/projects/{projectId}/papers/{paperId}")
    public ResponseEntity<Void> removeProjectPaper(
            @PathVariable UUID projectId,
            @PathVariable UUID paperId) {
        projectPaperService.remove(projectId, paperId);
        return ResponseEntity.noContent().build();
    }
}