package com.seapp.controller;

import java.util.List;
import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.seapp.dto.ApiResponse;
import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.dto.project.ProjectResponse;
import com.seapp.dto.project.ProjectSummaryResponse;
import com.seapp.dto.project.UpdateProjectRequest;
import com.seapp.dto.project.UpdateStageRequest;
import com.seapp.enums.JourneyStage;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.ProjectService;

import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/projects")
@RequiredArgsConstructor
public class ProjectController {

    private final ProjectService projectService;

    /**
     * POST /api/projects: Tạo dự án nghiên cứu mới.
     */
    @PostMapping
    public ResponseEntity<ApiResponse<ProjectResponse>> createProject(
            @AuthenticationPrincipal CustomUserDetails user,
            @Valid @RequestBody CreateProjectRequest request) {
        ProjectResponse response = projectService.createProject(user.getId(), request);
        return ApiResponse.created(response);
    }

    /**
     * GET /api/projects: Lấy danh sách dự án của người dùng hiện tại.
     */
    @GetMapping
    public ResponseEntity<ApiResponse<List<ProjectSummaryResponse>>> getMyProjects(
            @AuthenticationPrincipal CustomUserDetails user) {
        List<ProjectSummaryResponse> response = projectService.getMyProjects(user.getId());
        return ApiResponse.success(response);
    }

    /**
     * GET /api/projects/{id}: Xem chi tiết 1 dự án (thông tin, stages, thống kê paper/gap).
     */
    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<ProjectResponse>> getProjectDetail(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID id) {
        ProjectResponse response = projectService.getProjectDetail(user.getId(), id);
        return ApiResponse.success(response);
    }

    /**
     * PUT /api/projects/{id}: Cập nhật thông tin dự án.
     */
    @PutMapping("/{id}")
    public ResponseEntity<ApiResponse<ProjectResponse>> updateProject(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID id,
            @Valid @RequestBody UpdateProjectRequest request) {
        ProjectResponse response = projectService.updateProject(user.getId(), id, request);
        return ApiResponse.success(response);
    }

    /**
     * PUT /api/projects/{id}/stages/{stage}: Cập nhật trạng thái tiến độ của từng stage trong hành trình.
     */
    @PutMapping("/{id}/stages/{stage}")
    public ResponseEntity<ApiResponse<ProjectResponse>> updateStageStatus(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID id,
            @PathVariable JourneyStage stage,
            @Valid @RequestBody UpdateStageRequest request) {
        ProjectResponse response = projectService.updateStageStatus(
                user.getId(), id, stage, request.status(), request.completionNote());
        return ApiResponse.success(response);
    }

    /**
     * DELETE /api/projects/{id}: Xóa dự án nghiên cứu.
     */
    @DeleteMapping("/{id}")
    public ResponseEntity<ApiResponse<Void>> deleteProject(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID id) {
        projectService.deleteProject(user.getId(), id);
        return ApiResponse.success(null, "Xóa dự án thành công");
    }
}
