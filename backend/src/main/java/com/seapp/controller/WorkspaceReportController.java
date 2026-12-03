package com.seapp.controller;

import java.io.IOException;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Function;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;
import com.seapp.dto.ApiResponse;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.WorkspaceReportService;
import com.seapp.service.LiteratureSearchService;
import com.seapp.service.WorkspaceReportService.Turn;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import tools.jackson.databind.ObjectMapper;
import jakarta.validation.constraints.*;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api/projects/{projectId}/chat")
@RequiredArgsConstructor
public class WorkspaceReportController {
    private final WorkspaceReportService reports;
    private final LiteratureSearchService literature;
    private final ObjectMapper json;
    public record Request(@NotNull UUID requestId, @NotBlank @Size(max = 8000) String text,
            @NotNull @Pattern(regexp = "matrix|gaps|directions") String section,
            @NotNull @Size(max = 8000) String executionNote, UUID verificationGapId, UUID verificationSnapshotId,
            @Valid WorkspaceReportService.BenchmarkSelection benchmarkSelection) { }

    @PostMapping("/report")
    public ResponseEntity<ApiResponse<Turn>> report(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody Request request) {
        return ApiResponse.success(reports.reply(user.getId(), projectId, request.requestId(),
                request.text(), request.section(), request.executionNote(), request.verificationGapId(),
                request.verificationSnapshotId(), request.benchmarkSelection()));
    }

    @PostMapping(value = "/report/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public void streamReport(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
                             @Valid @RequestBody Request request, HttpServletResponse response) throws IOException {
        var prepared = reports.prepareReport(user.getId(), projectId, request.requestId(), request.text(),
                request.section(), request.verificationGapId(), request.verificationSnapshotId(), request.benchmarkSelection());
        stream(response, onText -> reports.finishReport(user.getId(), projectId, request.requestId(), request.text(),
                request.section(), request.executionNote(), prepared, onText));
    }

    public record PaperRequest(@NotNull UUID requestId, @NotBlank @Size(max = 8000) String text,
            @NotNull UUID searchId, @NotBlank @Size(max = 8000) String executionNote) { }

    @PostMapping(value = "/paper-report/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public void paperReport(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
                            @Valid @RequestBody PaperRequest request, HttpServletResponse response) throws IOException {
        var report = reports.preparePaperReport(user.getId(), projectId, request.requestId(), request.text(), request.searchId());
        stream(response, onText -> reports.finishPaperReport(user.getId(), projectId, request.requestId(), request.text(),
                request.executionNote(), report, onText));
    }

    @PostMapping(value = "/clarification-search/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public void searchAfterClarification(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
                                         HttpServletResponse response) throws IOException {
        var search = literature.searchAfterClarification(user.getId(), projectId);
        var report = reports.preparePaperReport(user.getId(), projectId, search.id(), "", search.id());
        stream(response, onText -> reports.finishAutomaticPaperReport(user.getId(), projectId, search.id(),
                search.query(), search.resultCount(), report, onText));
    }

    private void stream(HttpServletResponse response, Function<Consumer<String>, Turn> finish) throws IOException {
        response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
        response.setCharacterEncoding("UTF-8");
        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("X-Accel-Buffering", "no");
        var writer = response.getWriter();
        writer.write(": connected\n\n");
        writer.flush();
        var turn = finish.apply(delta -> {
            writer.write("data: " + json.writeValueAsString(Map.of("type", "text", "delta", delta)) + "\n\n");
            writer.flush();
        });
        writer.write("data: " + json.writeValueAsString(Map.of("type", "done", "turn", turn)) + "\n\n");
        writer.flush();
    }

    @GetMapping("/messages")
    public ResponseEntity<ApiResponse<List<Turn>>> messages(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(reports.messages(user.getId(), projectId));
    }
}
