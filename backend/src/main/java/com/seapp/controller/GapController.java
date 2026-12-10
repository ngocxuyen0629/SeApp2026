package com.seapp.controller;

import java.util.List;
import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import com.seapp.dto.ApiResponse;
import com.seapp.dto.gap.DirectionDto;
import com.seapp.dto.gap.GapDto;
import com.seapp.dto.gap.GenerateGapsRequest;
import com.seapp.dto.gap.ReviewGapRequest;
import com.seapp.dto.gap.SelectDirectionRequest;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.GapDiscoveryService;

import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/projects/{projectId}")
@RequiredArgsConstructor
@SecurityRequirement(name = "bearerAuth")
@Tag(name = "Gaps & Directions", description = "Research gaps (M5) and the research directions derived from them")
public class GapController {

    private final GapDiscoveryService gaps;

    @PostMapping("/gaps/generate")
    public ResponseEntity<ApiResponse<List<GapDto>>> generate(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody(required = false) GenerateGapsRequest request) {
        return ApiResponse.success(gaps.generate(user.getId(), projectId, request == null ? null : request.maxGaps()));
    }

    @PostMapping(value = "/gaps/generate/stream", produces = "text/event-stream")
    public void generateStream(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
            @Valid @RequestBody(required = false) GenerateGapsRequest request,
            jakarta.servlet.http.HttpServletResponse response) {
        WorkflowStream.run(response, progress -> gaps.generate(user.getId(), projectId,
                request == null ? null : request.maxGaps(), progress));
    }

    @GetMapping("/gaps")
    public ResponseEntity<ApiResponse<List<GapDto>>> list(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(gaps.list(user.getId(), projectId));
    }

    @PatchMapping("/gaps/{gapId}/review")
    public ResponseEntity<ApiResponse<GapDto>> review(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @PathVariable UUID gapId, @Valid @RequestBody ReviewGapRequest request) {
        return ApiResponse.success(gaps.review(user.getId(), projectId, gapId, request.verificationStatus()));
    }

    @GetMapping("/directions")
    public ResponseEntity<ApiResponse<List<DirectionDto>>> directions(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(gaps.listDirections(user.getId(), projectId));
    }

    @PatchMapping("/directions/{directionId}/select")
    public ResponseEntity<ApiResponse<DirectionDto>> select(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @PathVariable UUID directionId,
            @Valid @RequestBody SelectDirectionRequest request) {
        return ApiResponse.success(gaps.selectDirection(user.getId(), projectId, directionId, request.selectionStatus()));
    }
}
