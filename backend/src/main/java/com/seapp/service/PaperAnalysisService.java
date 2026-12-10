package com.seapp.service;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

import com.seapp.ai.AiPaperAnalysis;
import com.seapp.client.AiServiceClient;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.entity.Evidence;
import com.seapp.entity.Paper;
import com.seapp.entity.PaperAnalysis;
import com.seapp.entity.ResearchProject;
import com.seapp.enums.AnalysisScope;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.ExtractionStatus;
import com.seapp.enums.JourneyStage;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.PaperAnalysisRepository;
import com.seapp.repository.ProjectPaperPdfRepository;
import com.seapp.repository.ProjectPaperRepository;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class PaperAnalysisService {

    /** Unified extraction schema, in display order. */
    public static final List<String> FIELDS = List.of(
            "research_problem", "research_objective", "target_context", "methodology", "dataset_or_sample",
            "evaluation_metrics", "main_findings", "limitations", "future_work");

    private static final String NOT_REPORTED = PaperMapper.NOT_REPORTED;

    private final ProjectAccessService projectAccess;
    private final ProjectPaperRepository projectPaperRepository;
    private final ProjectPaperPdfRepository uploadedPdfs;
    private final PaperAnalysisRepository analysisRepository;
    private final EvidenceRepository evidenceRepository;
    private final AiServiceClient aiClient;
    private final PaperMapper mapper;
    private final TransactionTemplate tx;
    private final WorkflowEngineService workflow;
    private final EntityManager entityManager;

    private record AnalysisInput(AiPaperAnalysis.Request request, String sourcePdfSha256) {}

    /**
     * Runs the AI extraction for a paper in the project and stores it as a new analysis version.
     * The AI call happens outside any DB transaction because it can be slow.
     */
    public PaperAnalysisDto analyze(UUID userId, UUID projectId, UUID paperId, boolean readPdfTables) {
        return analyze(userId, projectId, paperId, readPdfTables, null);
    }

    public PaperAnalysisDto analyze(UUID userId, UUID projectId, UUID paperId, boolean readPdfTables,
            java.util.function.Consumer<String> progress) {
        AnalysisInput input = tx.execute(status -> {
            projectAccess.requireOwned(userId, projectId);
            Paper paper = requirePaperInProject(projectId, paperId);
            var upload = uploadedPdfs
                    .findFirstByProjectIdAndPaperIdAndConfirmedAtIsNotNullOrderByConfirmedAtDescIdDesc(
                            projectId, paperId, ProjectPaperPdfRepository.Reading.class);
            String fullText = upload.map(ProjectPaperPdfRepository.Reading::getFullText)
                    .filter(text -> !text.isBlank()).orElse(null);
            byte[] pdf = fullText == null || readPdfTables
                    ? upload.map(ProjectPaperPdfRepository.Reading::getPdf).orElse(null) : null;
            boolean hasAbstract = paper.getAbstractText() != null && !paper.getAbstractText().isBlank();
            AnalysisScope scope = fullText != null ? AnalysisScope.FULL_TEXT
                    : hasAbstract ? AnalysisScope.ABSTRACT : AnalysisScope.METADATA;
            var request = new AiPaperAnalysis.Request(paper.getId(), paper.getTitle(), paper.getAbstractText(),
                    mapper.readStringList(paper.getAuthors()), paper.getPublicationYear(),
                    paper.getPublicationVenue(), paper.getDoi(), fullText, paper.getSourceUrl(), upload.isEmpty(),
                    scope.name(), pdf, readPdfTables);
            return new AnalysisInput(request, upload.map(ProjectPaperPdfRepository.Reading::getSha256).orElse(null));
        });

        AiPaperAnalysis.Response response;
        try {
            response = progress == null ? aiClient.analyzePaper(input.request()) : aiClient.analyzePaper(input.request(), progress);
        } catch (RestClientException ex) {
            if (ex instanceof RestClientResponseException responseError
                    && responseError.getStatusCode().value() == HttpStatus.CONTENT_TOO_LARGE.value()) {
                throw new ApiException(ErrorCode.INVALID_REQUEST, "This document is too large to analyze.",
                        HttpStatus.CONTENT_TOO_LARGE);
            }
            throw new AiServiceException("AI service không phân tích được bài báo: " + ex.getMessage(), ex);
        }
        if (response == null || response.fields() == null) {
            throw new AiServiceException("AI service trả về kết quả rỗng", null);
        }

        if (progress != null) progress.accept("saving_analysis");
        return tx.execute(status -> save(userId, projectId, paperId, input, response));
    }

    private PaperAnalysisDto save(UUID userId, UUID projectId, UUID paperId, AnalysisInput input,
            AiPaperAnalysis.Response response) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);
        entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
        Paper paper = requirePaperInProject(projectId, paperId);
        String currentSha = uploadedPdfs
                .findFirstByProjectIdAndPaperIdAndConfirmedAtIsNotNullOrderByConfirmedAtDescIdDesc(
                        projectId, paperId, ProjectPaperPdfRepository.Revision.class)
                .map(ProjectPaperPdfRepository.Revision::getSha256).orElse(null);
        if (!Objects.equals(currentSha, input.sourcePdfSha256())) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "The PDF changed during analysis. Analyze the paper again.",
                    HttpStatus.CONFLICT);
        }
        Map<String, AiPaperAnalysis.Field> ai = response.fields();

        PaperAnalysis analysis = PaperAnalysis.builder()
                .project(project)
                .paper(paper)
                .version(analysisRepository.maxVersion(projectId, paperId) + 1)
                .sourcePdfSha256(input.sourcePdfSha256())
                .researchProblem(text(ai.get("research_problem")))
                .researchObjective(text(ai.get("research_objective")))
                .targetContext(text(ai.get("target_context")))
                .methodology(text(ai.get("methodology")))
                .datasetOrSample(text(ai.get("dataset_or_sample")))
                .evaluationMetrics(mapper.toJson(items(ai.get("evaluation_metrics"))))
                .mainFindings(text(ai.get("main_findings")))
                .limitations(text(ai.get("limitations")))
                .futureWork(text(ai.get("future_work")))
                .analysisScope(scope(response, input.request()))
                .extractionStatus(ExtractionStatus.COMPLETED)
                .confidenceScore(score(response.confidence()))
                .build();
        analysis = analysisRepository.save(analysis);

        // One Evidence row per quote, linked to the paper and the analysis and tagged with the field it supports.
        List<Evidence> evidence = new ArrayList<>();
        Map<String, Object> matrix = new LinkedHashMap<>();
        for (String field : FIELDS) {
            AiPaperAnalysis.Field f = ai.get(field);
            boolean reported = isReported(f);
            List<Evidence> forField = new ArrayList<>();
            if (reported && f.evidence() != null) {
                for (AiPaperAnalysis.Quote q : f.evidence()) {
                    if (q == null || q.text() == null || q.text().isBlank()) {
                        continue;
                    }
                    Map<String, String> location = new LinkedHashMap<>();
                    location.put("field", field);
                    location.put("location", q.location());
                    if (q.sectionUrl() != null) {
                        location.put("sectionUrl", q.sectionUrl());
                        location.put("url", q.sourceUrl());
                    }
                    if (response.pdfSha256() != null && response.pdfSha256().matches("[0-9a-f]{64}")
                            && q.location() != null && q.location().matches("PDF p\\. [1-9][0-9]*")) {
                        location.put("pdfSha256", response.pdfSha256());
                    }
                    forField.add(Evidence.builder()
                            .project(project)
                            .paper(paper)
                            .paperAnalysis(analysis)
                            .evidenceText(q.text().strip())
                            .sourceLocation(mapper.toJson(location))
                            .evidenceType(evidenceType(field))
                            .originType(EvidenceOrigin.PAPER)
                            .confidenceScore(score(f.confidence()))
                            .build());
                }
            }
            evidence.addAll(evidenceRepository.saveAll(forField));
            Map<String, Object> cell = new LinkedHashMap<>();
            cell.put("reported", reported);
            cell.put("evidenceIds", forField.stream().map(Evidence::getId).toList());
            matrix.put(field, cell);
        }
        analysis.setMatrixData(mapper.toJson(matrix));
        analysis = analysisRepository.save(analysis);

        workflow.autoAdvanceIfEligible(projectId, JourneyStage.PAPER_ANALYSIS);
        return mapper.toDto(analysis, evidence);
    }

    /** The scope the AI service reports wins: it may have found the full text or have had nothing to read. */
    private static AnalysisScope scope(AiPaperAnalysis.Response response, AiPaperAnalysis.Request request) {
        String s = response.scope() != null ? response.scope() : request.scope();
        try {
            return AnalysisScope.valueOf(s);
        } catch (IllegalArgumentException ex) {
            return AnalysisScope.valueOf(request.scope());
        }
    }

    private Paper requirePaperInProject(UUID projectId, UUID paperId) {
        return projectPaperRepository.findByProjectIdAndPaperId(projectId, paperId)
                .orElseThrow(() -> new ResourceNotFoundException("Bài báo không thuộc dự án: " + paperId))
                .getPaper();
    }

    private static boolean isReported(AiPaperAnalysis.Field f) {
        if (f == null) {
            return false;
        }
        if (f.items() != null && f.items().stream().anyMatch(PaperAnalysisService::hasContent)) {
            return true;
        }
        return hasContent(f.value());
    }

    private static boolean hasContent(String v) {
        if (v == null || v.isBlank()) {
            return false;
        }
        String n = v.strip().toLowerCase();
        return !(n.equals("unknown") || n.equals("not reported") || n.equals("n/a") || n.equals("none"));
    }

    /** "Not Reported" is stored explicitly so absent fields are never confused with empty ones. */
    private static String text(AiPaperAnalysis.Field f) {
        return f != null && hasContent(f.value()) ? f.value().strip() : NOT_REPORTED;
    }

    private static List<String> items(AiPaperAnalysis.Field f) {
        if (f == null || f.items() == null) {
            return List.of();
        }
        return f.items().stream().filter(PaperAnalysisService::hasContent).map(String::strip).toList();
    }

    private static BigDecimal score(Double d) {
        if (d == null) {
            return null;
        }
        double clamped = Math.max(0d, Math.min(1d, d));
        return BigDecimal.valueOf(clamped).setScale(4, RoundingMode.HALF_UP);
    }

    private static EvidenceType evidenceType(String field) {
        return switch (field) {
            case "limitations" -> EvidenceType.AUTHOR_LIMITATION;
            case "main_findings" -> EvidenceType.RESEARCH_FINDING;
            case "methodology" -> EvidenceType.METHODOLOGY;
            case "dataset_or_sample" -> EvidenceType.DATASET;
            case "future_work" -> EvidenceType.FUTURE_WORK;
            default -> EvidenceType.CONTEXTUAL_EVIDENCE;
        };
    }
}
