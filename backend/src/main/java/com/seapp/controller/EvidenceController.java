package com.seapp.controller;

import java.util.List;
import java.util.UUID;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.domain.Sort;
import org.springframework.data.web.PageableDefault;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.seapp.dto.ApiResponse;
import com.seapp.dto.evidence.CreateEvidenceRequest;
import com.seapp.dto.evidence.DirectionEvidenceLinkDto;
import com.seapp.dto.evidence.EvidenceDetailDto;
import com.seapp.dto.evidence.EvidenceFilterCriteria;
import com.seapp.dto.evidence.EvidenceStatsDto;
import com.seapp.dto.evidence.EvidenceSummaryDto;
import com.seapp.dto.evidence.GapEvidenceLinkDto;
import com.seapp.dto.evidence.LinkEvidenceRequest;
import com.seapp.dto.evidence.UpdateEvidenceRequest;
import com.seapp.dto.evidence.VerifyEvidenceRequest;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.RelationType;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.EvidenceService;

import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/projects/{projectId}")
@RequiredArgsConstructor
public class EvidenceController {

    private final EvidenceService evidenceService;

    @GetMapping("/evidence")
    public ResponseEntity<ApiResponse<Page<EvidenceSummaryDto>>> list(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @RequestParam(required = false) UUID paperId,
            @RequestParam(required = false) EvidenceType evidenceType,
            @RequestParam(required = false) EvidenceOrigin originType,
            @RequestParam(required = false) EvidenceVerificationStatus verificationStatus,
            @RequestParam(required = false) String search,
            @PageableDefault(size = 20, sort = "createdAt", direction = Sort.Direction.DESC) Pageable pageable) {

        EvidenceFilterCriteria criteria = new EvidenceFilterCriteria(
                paperId, evidenceType, originType, verificationStatus, search
        );
        return ApiResponse.success(evidenceService.list(user.getId(), projectId, criteria, pageable));
    }

    @GetMapping("/evidence/stats")
    public ResponseEntity<ApiResponse<EvidenceStatsDto>> stats(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(evidenceService.getStats(user.getId(), projectId));
    }

    @GetMapping("/evidence/{evidenceId}")
    public ResponseEntity<ApiResponse<EvidenceDetailDto>> detail(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID evidenceId) {
        return ApiResponse.success(evidenceService.getDetail(user.getId(), projectId, evidenceId));
    }

    @PostMapping("/evidence")
    public ResponseEntity<ApiResponse<EvidenceDetailDto>> create(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @Valid @RequestBody CreateEvidenceRequest request) {
        return ApiResponse.created(evidenceService.createManual(user.getId(), projectId, request));
    }

    @PutMapping("/evidence/{evidenceId}")
    public ResponseEntity<ApiResponse<EvidenceDetailDto>> update(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID evidenceId,
            @Valid @RequestBody UpdateEvidenceRequest request) {
        return ApiResponse.success(evidenceService.update(user.getId(), projectId, evidenceId, request));
    }

    @PatchMapping("/evidence/{evidenceId}/verify")
    public ResponseEntity<ApiResponse<EvidenceDetailDto>> verify(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID evidenceId,
            @Valid @RequestBody VerifyEvidenceRequest request) {
        return ApiResponse.success(evidenceService.verify(user.getId(), projectId, evidenceId, request));
    }

    @DeleteMapping("/evidence/{evidenceId}")
    public ResponseEntity<Void> delete(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID evidenceId) {
        evidenceService.delete(user.getId(), projectId, evidenceId);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/gaps/{gapId}/evidence")
    public ResponseEntity<ApiResponse<GapEvidenceLinkDto>> linkToGap(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID gapId,
            @Valid @RequestBody LinkEvidenceRequest request) {
        return ApiResponse.created(evidenceService.linkToGap(user.getId(), projectId, gapId, request));
    }

    @DeleteMapping("/gaps/{gapId}/evidence/{evidenceId}")
    public ResponseEntity<Void> unlinkFromGap(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID gapId,
            @PathVariable UUID evidenceId,
            @RequestParam RelationType relationshipType) {
        evidenceService.unlinkFromGap(user.getId(), projectId, gapId, evidenceId, relationshipType);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/gaps/{gapId}/evidence")
    public ResponseEntity<ApiResponse<List<GapEvidenceLinkDto>>> listGapEvidences(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID gapId) {
        return ApiResponse.success(evidenceService.getGapEvidences(user.getId(), projectId, gapId));
    }

    @PostMapping("/directions/{directionId}/evidence")
    public ResponseEntity<ApiResponse<DirectionEvidenceLinkDto>> linkToDirection(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID directionId,
            @Valid @RequestBody LinkEvidenceRequest request) {
        return ApiResponse.created(evidenceService.linkToDirection(user.getId(), projectId, directionId, request));
    }

    @DeleteMapping("/directions/{directionId}/evidence/{evidenceId}")
    public ResponseEntity<Void> unlinkFromDirection(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID directionId,
            @PathVariable UUID evidenceId,
            @RequestParam RelationType relationshipType) {
        evidenceService.unlinkFromDirection(user.getId(), projectId, directionId, evidenceId, relationshipType);
        return ResponseEntity.noContent().build();
    }

    @GetMapping("/directions/{directionId}/evidence")
    public ResponseEntity<ApiResponse<List<DirectionEvidenceLinkDto>>> listDirectionEvidences(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID directionId) {
        return ApiResponse.success(evidenceService.getDirectionEvidences(user.getId(), projectId, directionId));
    }
}
