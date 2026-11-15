package com.seapp.controller;

import java.util.List;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import com.seapp.dto.ApiResponse;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.WorkspaceReportService;
import com.seapp.service.WorkspaceReportService.Turn;
import jakarta.validation.Valid;
import jakarta.validation.constraints.*;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/projects/{projectId}/chat")
@RequiredArgsConstructor
public class WorkspaceReportController {
    private final WorkspaceReportService reports;
    public record Request(@NotNull UUID requestId, @NotBlank @Size(max = 8000) String text,
            @NotNull @Pattern(regexp = "matrix|gaps|directions") String section,
            @NotNull @Size(max = 8000) String executionNote) { }

    @PostMapping("/report")
    public ResponseEntity<ApiResponse<Turn>> report(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody Request request) {
        return ApiResponse.success(reports.reply(user.getId(), projectId, request.requestId(),
                request.text(), request.section(), request.executionNote()));
    }

    @GetMapping("/messages")
    public ResponseEntity<ApiResponse<List<Turn>>> messages(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(reports.messages(user.getId(), projectId));
    }
}
