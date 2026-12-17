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
import com.seapp.dto.paper.BenchmarkSuggestionDto;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.BenchmarkSuggestionService;

import jakarta.validation.Valid;
import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/projects/{projectId}/benchmark-suggestions")
@RequiredArgsConstructor
public class BenchmarkSuggestionController {
    private final BenchmarkSuggestionService suggestions;

    @GetMapping
    public ResponseEntity<ApiResponse<BenchmarkSuggestionDto>> get(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId) {
        return ApiResponse.success(suggestions.get(user.getId(), projectId));
    }

    @PostMapping("/discover")
    public ResponseEntity<ApiResponse<BenchmarkSuggestionDto>> discover(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId) {
        return ApiResponse.success(suggestions.discover(user.getId(), projectId));
    }

    @PostMapping("/discover/stream")
    public void discoverStream(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
                               HttpServletResponse response) {
        WorkflowStream.run(response, progress -> suggestions.discover(user.getId(), projectId, progress));
    }

    @PostMapping("/add")
    public ResponseEntity<ApiResponse<BenchmarkSuggestionDto>> add(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
            @Valid @RequestBody BenchmarkSuggestionDto.AddRequest request) {
        return ApiResponse.success(suggestions.add(user.getId(), projectId, request.suggestionId()));
    }

}
