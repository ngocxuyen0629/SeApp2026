package com.seapp.controller;

import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.seapp.dto.ApiResponse;
import com.seapp.dto.workflow.AdvanceStageRequest;
import com.seapp.dto.workflow.JourneyProgressResponse;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.WorkflowEngineService;

import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/projects/{projectId}/journey")
@RequiredArgsConstructor
public class WorkflowController {

    private final WorkflowEngineService workflowEngineService;

    /**
     * GET /api/projects/{projectId}/journey: Lấy chi tiết tiến trình hành trình nghiên cứu.
     */
    @GetMapping
    public ResponseEntity<ApiResponse<JourneyProgressResponse>> getJourneyProgress(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        JourneyProgressResponse response = workflowEngineService.getJourneyProgress(user.getId(), projectId);
        return ApiResponse.success(response);
    }

    /**
     * POST /api/projects/{projectId}/journey/advance: Kích hoạt chuyển stage kế tiếp.
     */
    @PostMapping("/advance")
    public ResponseEntity<ApiResponse<JourneyProgressResponse>> advanceStage(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @Valid @RequestBody AdvanceStageRequest request) {
        JourneyProgressResponse response = workflowEngineService.advanceStage(user.getId(), projectId, request);
        return ApiResponse.success(response);
    }
}
