package com.seapp.controller;

import com.seapp.dto.ApiResponse;
import com.seapp.dto.LiteratureSearchRequest;
import com.seapp.dto.LiteratureSearchResponse;
import com.seapp.dto.LiteratureSearchSummary;
import com.seapp.service.LiteratureSearchService;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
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
            @PathVariable UUID projectId,
            @Valid @RequestBody LiteratureSearchRequest req) {
        LiteratureSearchResponse res = service.search(projectId, req);
        return ApiResponse.created(res);
    }

    @GetMapping
    public ResponseEntity<ApiResponse<List<LiteratureSearchSummary>>> list(@PathVariable UUID projectId) {
        return ApiResponse.success(service.listByProject(projectId));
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
    public ResponseEntity<ApiResponse<LiteratureSearchResponse>> get(@PathVariable UUID id) {
        return ApiResponse.success(service.getById(id));
    }
}