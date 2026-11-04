package com.seapp.controller;

import java.util.UUID;

import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import tools.jackson.databind.JsonNode;
import com.seapp.dto.ApiResponse;
import com.seapp.dto.clarification.RetryRequest;
import com.seapp.dto.clarification.TurnRequest;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.ClarificationService;

import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

/** Authenticated gateway to the M2 clarification module (the AI service key never leaves the backend). */
@RestController
@RequestMapping("/api/projects/{projectId}/clarification")
@RequiredArgsConstructor
@SecurityRequirement(name = "bearerAuth")
@Tag(name = "Clarification", description = "Problem clarification conversation (M2)")
public class ClarificationController {

    private final ClarificationService clarification;

    /** Opens the project's session if needed and returns its state. */
    @PostMapping("/session")
    public ResponseEntity<ApiResponse<JsonNode>> open(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(clarification.open(user.getId(), projectId));
    }

    @GetMapping("/session")
    public ResponseEntity<ApiResponse<JsonNode>> get(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(clarification.get(user.getId(), projectId));
    }

    @PostMapping("/turns")
    public ResponseEntity<ApiResponse<JsonNode>> turn(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody TurnRequest request) {
        return ApiResponse.success(clarification.turn(user.getId(), projectId, request.text(),
                request.clientTurnId(), request.expectedRevision()));
    }

    @PostMapping("/actions")
    public ResponseEntity<ApiResponse<JsonNode>> action(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @RequestBody JsonNode request) {
        return ApiResponse.success(clarification.action(user.getId(), projectId, request));
    }

    @PostMapping("/retry")
    public ResponseEntity<ApiResponse<JsonNode>> retry(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody RetryRequest request) {
        return ApiResponse.success(clarification.retry(user.getId(), projectId, request.clientTurnId(),
                request.expectedRevision()));
    }

    @GetMapping("/messages")
    public ResponseEntity<ApiResponse<JsonNode>> messages(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @RequestParam(required = false) Integer afterSequence) {
        return ApiResponse.success(clarification.messages(user.getId(), projectId, afterSequence));
    }

    @GetMapping("/profiles")
    public ResponseEntity<ApiResponse<JsonNode>> profiles(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(clarification.profiles(user.getId(), projectId));
    }
}
