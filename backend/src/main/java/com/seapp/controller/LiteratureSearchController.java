package com.seapp.controller;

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
import jakarta.servlet.http.HttpServletResponse;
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

    @GetMapping
    public ResponseEntity<ApiResponse<List<LiteratureSearchSummary>>> list(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(service.listByProject(user.getId(), projectId));
    }

    @PostMapping("/automatic")
    public ResponseEntity<ApiResponse<LiteratureSearchResponse>> automatic(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId) {
        return ApiResponse.success(service.searchAfterClarification(user.getId(), projectId));
    }

    @PostMapping("/stream")
    public void searchStream(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
                             @Valid @RequestBody LiteratureSearchRequest req, HttpServletResponse response) {
        WorkflowStream.run(response, progress -> service.search(user.getId(), projectId, req, progress));
    }

    @PostMapping("/automatic/stream")
    public void automaticStream(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
                                HttpServletResponse response) {
        WorkflowStream.run(response, progress -> service.searchAfterClarification(user.getId(), projectId, progress));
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
