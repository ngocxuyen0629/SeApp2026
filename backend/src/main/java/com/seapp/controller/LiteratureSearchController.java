package com.seapp.controller;

import com.seapp.client.AiScholarClient.BenchmarkChoice;
import com.seapp.dto.ApiResponse;
import com.seapp.dto.LiteratureSearchRequest;
import com.seapp.dto.LiteratureSearchResponse;
import com.seapp.dto.LiteratureSearchSummary;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.LiteratureSearchService;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;

@RestController
@RequestMapping("/api/projects/{projectId}/literature-searches")
public class LiteratureSearchController {

    private final LiteratureSearchService service;

    public LiteratureSearchController(LiteratureSearchService service) {
        this.service = service;
    }

    @PostMapping
    public ResponseEntity<ApiResponse<LiteratureSearchResponse>> search(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @Valid @RequestBody LiteratureSearchRequest req) {
        LiteratureSearchResponse res = service.search(user.getId(), projectId, req);
        return ApiResponse.created(res);
    }

    @PostMapping("/benchmarks")
    public ResponseEntity<ApiResponse<List<BenchmarkChoice>>> findBenchmarks(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId) {
        return ApiResponse.success(service.findBenchmarks(user.getId(), projectId));
    }

    @PostMapping("/benchmark-runs")
    public ResponseEntity<ApiResponse<LiteratureSearchResponse>> startBenchmark(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
            @RequestBody BenchmarkChoice selection) {
        return ApiResponse.created(service.startBenchmark(user.getId(), projectId, selection));
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<LiteratureSearchSummary>>> list(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(service.listByProject(user.getId(), projectId));
    }
}

@RestController
@RequestMapping("/api/literature-searches")
class LiteratureSearchDetailController {
    private final LiteratureSearchService service;

    public LiteratureSearchDetailController(LiteratureSearchService service) {
        this.service = service;
    }

    @GetMapping("/{id}")
    public ResponseEntity<ApiResponse<LiteratureSearchResponse>> get(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID id,
            @RequestParam(defaultValue = "RANKED") LiteratureSearchService.View view) {
        return ApiResponse.success(service.getById(user.getId(), id, view));
    }
}
