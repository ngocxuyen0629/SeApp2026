package com.seapp.controller;

import java.util.Map;
import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.ExceptionHandler;
import com.seapp.exception.GapVerificationException;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RestController;

import com.seapp.dto.ApiResponse;
import com.seapp.client.GapVerificationClient.Progress;
import com.seapp.dto.verification.GapVerificationReportResponse;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.GapVerificationService;

import jakarta.validation.Valid;
import jakarta.validation.constraints.NotNull;
import lombok.RequiredArgsConstructor;

/**
 * M6: gap verification and research direction endpoints.
 * POST /verify runs the AI counter-evidence check; GET reads the last persisted report.
 */
@RestController
@RequiredArgsConstructor
public class GapVerificationController {

    private final GapVerificationService gapVerificationService;

    @ExceptionHandler(GapVerificationException.class)
    public ResponseEntity<ApiResponse<Object>> verificationError(GapVerificationException ex) {
        return ApiResponse.error(ex.getStatus(), ex.getMessage(), ex.getCode());
    }

    public record SelectDirectionRequest(@NotNull Boolean selected) {
    }

    @PostMapping("/api/projects/{projectId}/gaps/{gapId}/verification")
    public ResponseEntity<ApiResponse<GapVerificationReportResponse>> verify(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID gapId) {
        GapVerificationReportResponse response = gapVerificationService.verify(user.getId(), projectId, gapId);
        return ApiResponse.success(response);
    }

    @PostMapping(value = "/api/projects/{projectId}/gaps/{gapId}/verification/stream", produces = "text/event-stream")
    public void verifyStream(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
            @PathVariable UUID gapId, jakarta.servlet.http.HttpServletResponse response) {
        WorkflowStream.run(response, progress -> gapVerificationService.verify(user.getId(), projectId, gapId, progress));
    }

    @GetMapping("/api/projects/{projectId}/gaps/{gapId}/verification")
    public ResponseEntity<ApiResponse<GapVerificationReportResponse>> report(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID gapId) {
        GapVerificationReportResponse response = gapVerificationService.getReport(user.getId(), projectId, gapId);
        return ApiResponse.success(response);
    }

    @GetMapping("/api/projects/{projectId}/gaps/{gapId}/verification/progress")
    public ResponseEntity<ApiResponse<Progress>> progress(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID gapId) {
        return ApiResponse.success(gapVerificationService.progress(user.getId(), projectId, gapId));
    }

    @PostMapping("/api/projects/{projectId}/directions/{directionId}/selection")
    public ResponseEntity<ApiResponse<Map<String, String>>> select(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID directionId,
            @Valid @RequestBody SelectDirectionRequest request) {
        boolean selected = request.selected();
        gapVerificationService.selectDirection(user.getId(), projectId, directionId, selected);
        return ApiResponse.success(Map.of("selection", selected ? "SELECTED" : "PROPOSED"));
    }

}
