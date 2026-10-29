package com.seapp.controller;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import com.seapp.dto.ApiResponse;
import com.seapp.dto.verification.GapVerificationReportResponse;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.GapVerificationService;
import com.seapp.service.ProjectAccessService;
import com.seapp.entity.ResearchGap;
import com.seapp.repository.ResearchGapRepository;

import lombok.RequiredArgsConstructor;

/**
 * M6: gap verification and research direction endpoints.
 * POST /verify runs the AI counter-evidence check; GET reads the last persisted report.
 */
@RestController
@RequiredArgsConstructor
public class GapVerificationController {

    private final GapVerificationService gapVerificationService;
    private final ProjectAccessService access;
    private final ResearchGapRepository gapRepository;

    public record SelectDirectionRequest(Boolean selected) {
    }

    @PostMapping("/api/projects/{projectId}/gaps/{gapId}/verification")
    public ResponseEntity<ApiResponse<GapVerificationReportResponse>> verify(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID gapId) {
        GapVerificationReportResponse response = gapVerificationService.verify(user.getId(), projectId, gapId);
        return ApiResponse.success(response);
    }

    @GetMapping("/api/projects/{projectId}/gaps/{gapId}/verification")
    public ResponseEntity<ApiResponse<GapVerificationReportResponse>> report(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID gapId) {
        GapVerificationReportResponse response = gapVerificationService.getReport(user.getId(), projectId, gapId);
        return ApiResponse.success(response);
    }

    @PostMapping("/api/projects/{projectId}/directions/{directionId}/selection")
    public ResponseEntity<ApiResponse<Map<String, String>>> select(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID directionId,
            @RequestBody(required = false) SelectDirectionRequest request) {
        gapVerificationService.selectDirection(
                user.getId(), projectId, directionId,
                request == null || request.selected() != Boolean.FALSE);
        return ApiResponse.success(Map.of("selection", "SELECTED"));
    }

    /** Minimal read-only gap listing so the M6 flow can pick a gap to verify (M5 owns richer views). */
    @GetMapping("/api/projects/{projectId}/gaps")
    public ResponseEntity<ApiResponse<List<GapSummaryDto>>> listGaps(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        access.requireOwned(user.getId(), projectId);
        List<GapSummaryDto> gaps = gapRepository.findByProjectIdOrderByCreatedAtDesc(projectId).stream()
                .map(GapVerificationController::toSummary)
                .toList();
        return ApiResponse.success(gaps);
    }

    private static GapSummaryDto toSummary(ResearchGap g) {
        return new GapSummaryDto(g.getId(), g.getTitle(), g.getDescription(),
                g.getGapType().name(), g.getVerificationStatus().name(), g.getUpdatedAt());
    }

    public record GapSummaryDto(UUID id, String title, String description, String gapType,
            String verificationStatus, java.time.Instant updatedAt) {
    }
}
