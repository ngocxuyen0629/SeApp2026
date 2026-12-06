package com.seapp.controller;

import java.util.UUID;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;
import com.seapp.dto.ApiResponse;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.WorkspaceChatService;
import com.seapp.service.WorkspaceSourceService;
import com.seapp.dto.SourceToolRequest;
import java.util.List;
import jakarta.validation.Valid;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import lombok.RequiredArgsConstructor;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/projects/{projectId}/chat")
@RequiredArgsConstructor
public class WorkspaceChatController {
    private final WorkspaceChatService service;
    private final WorkspaceSourceService sources;
    public record Message(@NotBlank @Size(max = 8000) String text, UUID activeGapId, UUID gapReportId) { }

    @PostMapping("/plan")
    public ResponseEntity<ApiResponse<JsonNode>> plan(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody Message message) {
        return ApiResponse.success(service.plan(user.getId(), projectId, message.text(), message.activeGapId(), message.gapReportId()));
    }

    @PostMapping("/sources")
    public ResponseEntity<ApiResponse<List<WorkspaceSourceService.SourcePaper>>> sources(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
            @Valid @RequestBody SourceToolRequest request) {
        return ApiResponse.success(sources.fetch(user.getId(), projectId, request));
    }
}
