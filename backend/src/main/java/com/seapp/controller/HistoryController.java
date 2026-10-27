package com.seapp.controller;

import java.util.UUID;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.seapp.dto.ApiResponse;
import com.seapp.dto.history.AgentRunDetailResponse;
import com.seapp.dto.history.HistoryEventResponse;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.ActivityHistoryService;

import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/projects/{projectId}")
@RequiredArgsConstructor
public class HistoryController {

    private final ActivityHistoryService activityHistoryService;

    /**
     * GET /api/projects/{projectId}/history: Lấy timeline lịch sử hoạt động (phân trang).
     */
    @GetMapping("/history")
    public ResponseEntity<ApiResponse<Page<HistoryEventResponse>>> getProjectTimeline(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PageableDefault(size = 20) Pageable pageable) {
        Page<HistoryEventResponse> response = activityHistoryService.getProjectTimeline(user.getId(), projectId, pageable);
        return ApiResponse.success(response);
    }

    /**
     * GET /api/projects/{projectId}/agent-runs: Lấy danh sách các lần chạy của AI Agent (phân trang).
     */
    @GetMapping("/agent-runs")
    public ResponseEntity<ApiResponse<Page<AgentRunDetailResponse>>> getAgentRuns(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PageableDefault(size = 10, sort = "createdAt", direction = Sort.Direction.DESC) Pageable pageable) {
        Page<AgentRunDetailResponse> response = activityHistoryService.getAgentRuns(user.getId(), projectId, pageable);
        return ApiResponse.success(response);
    }

    /**
     * GET /api/projects/{projectId}/agent-runs/{runId}: Lấy chi tiết run kèm logs.
     */
    @GetMapping("/agent-runs/{runId}")
    public ResponseEntity<ApiResponse<AgentRunDetailResponse>> getAgentRunDetail(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID runId) {
        AgentRunDetailResponse response = activityHistoryService.getAgentRunDetail(user.getId(), projectId, runId);
        return ApiResponse.success(response);
    }
}
