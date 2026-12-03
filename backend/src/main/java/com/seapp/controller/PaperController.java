package com.seapp.controller;

import java.util.List;
import java.util.UUID;

import org.springframework.http.CacheControl;
import org.springframework.http.ContentDisposition;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PatchMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import com.seapp.dto.ApiResponse;
import com.seapp.dto.paper.AddPaperRequest;
import com.seapp.dto.paper.CitationNeighborhood;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.dto.paper.PaperDetailDto;
import com.seapp.dto.paper.PaperDto;
import com.seapp.dto.paper.PaperPdfDto;
import com.seapp.dto.paper.ResearchMatrixDto;
import com.seapp.dto.paper.UpdateProjectPaperRequest;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.PaperAnalysisService;
import com.seapp.service.PaperCitationService;
import com.seapp.service.PaperService;
import com.seapp.service.ProjectPaperPdfService;

import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

@RestController
@RequestMapping("/api")
@RequiredArgsConstructor
public class PaperController {
    private static final String PROJECT_PDFS = "/projects/{projectId}/papers/pdf";

    private final PaperService paperService;
    private final PaperAnalysisService analysisService;
    private final ProjectPaperPdfService pdfService;
    private final PaperCitationService citations;

    @PostMapping(path = PROJECT_PDFS + "/benchmark-suggestions", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<ApiResponse<List<PaperPdfDto.BenchmarkSuggestion>>> suggestPdfBenchmarks(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
            @RequestParam(required = false) MultipartFile file) {
        return ApiResponse.success(pdfService.suggestBenchmarks(user.getId(), projectId, file));
    }

    @PostMapping(path = PROJECT_PDFS + "/inspect", consumes = MediaType.MULTIPART_FORM_DATA_VALUE)
    public ResponseEntity<ApiResponse<PaperPdfDto>> inspectPdf(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @RequestParam(required = false) MultipartFile file,
            @RequestParam(required = false) String benchmark) {
        return ApiResponse.success(pdfService.inspect(user.getId(), projectId, file, benchmark));
    }

    @PostMapping(PROJECT_PDFS + "/{uploadId}/confirm")
    public ResponseEntity<ApiResponse<PaperPdfDto>> confirmPdf(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @PathVariable UUID uploadId,
            @Valid @RequestBody(required = false) PaperPdfDto.ConfirmRequest request) {
        return ApiResponse.success(pdfService.confirm(user.getId(), projectId, uploadId,
                request == null ? null : request.title()));
    }

    @GetMapping(PROJECT_PDFS)
    public ResponseEntity<ApiResponse<List<PaperPdfDto>>> listPdfs(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @RequestParam(required = false) String benchmark) {
        return ApiResponse.success(pdfService.list(user.getId(), projectId, benchmark));
    }

    @GetMapping(PROJECT_PDFS + "/{uploadId}/file")
    public ResponseEntity<byte[]> pdfFile(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @PathVariable UUID uploadId) {
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_PDF).cacheControl(CacheControl.noStore())
                .header(HttpHeaders.CONTENT_DISPOSITION, ContentDisposition.inline().filename("paper.pdf").build().toString())
                .body(pdfService.file(user.getId(), projectId, uploadId));
    }

    @PostMapping("/projects/{projectId}/papers")
    public ResponseEntity<ApiResponse<PaperDetailDto>> addPaper(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody AddPaperRequest request) {
        return ApiResponse.created(paperService.addPaper(user.getId(), projectId, request));
    }

    @GetMapping("/projects/{projectId}/papers")
    public ResponseEntity<ApiResponse<List<PaperDetailDto>>> list(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(paperService.list(user.getId(), projectId));
    }

    @GetMapping("/projects/{projectId}/papers/{paperId}")
    public ResponseEntity<ApiResponse<PaperDetailDto>> detail(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @PathVariable UUID paperId) {
        return ApiResponse.success(paperService.detail(user.getId(), projectId, paperId));
    }

    @GetMapping("/projects/{projectId}/papers/{paperId}/citation-graph")
    public ResponseEntity<ApiResponse<CitationNeighborhood>> citationGraph(
            @AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
            @PathVariable UUID paperId, @RequestParam(required = false) String expand) {
        return ApiResponse.success(citations.get(user.getId(), projectId, paperId, expand));
    }

    /** Links a paper that already exists (e.g. a literature-search result) into the project. */
    @PostMapping("/projects/{projectId}/papers/{paperId}")
    public ResponseEntity<ApiResponse<PaperDetailDto>> linkPaper(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @PathVariable UUID paperId) {
        return ApiResponse.created(paperService.linkPaper(user.getId(), projectId, paperId));
    }

    @PatchMapping("/projects/{projectId}/papers/{paperId}")
    public ResponseEntity<ApiResponse<PaperDetailDto>> updateProjectPaper(
            @AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId,
            @PathVariable UUID paperId,
            @Valid @RequestBody UpdateProjectPaperRequest request) {
        return ApiResponse.success(paperService.updateProjectPaper(user.getId(), projectId, paperId, request));
    }

    @DeleteMapping("/projects/{projectId}/papers/{paperId}")
    public ResponseEntity<Void> removeProjectPaper(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @PathVariable UUID paperId) {
        paperService.removeProjectPaper(user.getId(), projectId, paperId);
        return ResponseEntity.noContent().build();
    }

    @PostMapping("/projects/{projectId}/papers/{paperId}/analyze")
    public ResponseEntity<ApiResponse<PaperAnalysisDto>> analyze(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @PathVariable UUID paperId) {
        return ApiResponse.success(analysisService.analyze(user.getId(), projectId, paperId));
    }

    @GetMapping("/projects/{projectId}/matrix")
    public ResponseEntity<ApiResponse<ResearchMatrixDto>> matrix(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @RequestParam(required = false) List<UUID> paperIds) {
        return ApiResponse.success(paperService.matrix(user.getId(), projectId, paperIds));
    }


    /** Looks a paper up across all projects of the current user. */
    @GetMapping("/papers/{paperId}")
    public ResponseEntity<ApiResponse<PaperDto>> getPaper(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID paperId) {
        return ApiResponse.success(paperService.toDto(paperService.findPaper(paperId)));
    }
}
