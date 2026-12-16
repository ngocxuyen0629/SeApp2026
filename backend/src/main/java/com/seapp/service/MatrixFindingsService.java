package com.seapp.service;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.stream.Stream;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.server.ResponseStatusException;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.seapp.client.AiServiceClient;
import com.seapp.dto.paper.MatrixFindings;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.RelevanceStatus;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class MatrixFindingsService {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int MAX_SOURCES = 60;
    private static final String NO_FINDINGS = "Not enough cited evidence to summarize this comparison.";
    private static final List<String> BENCHMARK_FIELDS = List.of("main_findings", "evaluation_metrics", "methodology");
    private static final List<String> SUMMARY_FIELDS = Stream.concat(
            Stream.of("main_findings", "methodology", "dataset_or_sample", "evaluation_metrics", "limitations"),
            PaperAnalysisService.FIELDS.stream()).distinct().toList();
    private final PaperService papers;
    private final AiServiceClient ai;
    private final JdbcTemplate jdbc;

    public MatrixFindings load(UUID projectId) {
        return jdbc.query("SELECT snapshot::text FROM project_matrix_findings WHERE project_id = ?",
                (result, row) -> decode(result.getString(1)), projectId).stream().findFirst().orElse(null);
    }

    public MatrixFindings generate(UUID userId, UUID projectId, boolean benchmarkEvidence) {
        return generate(userId, projectId, benchmarkEvidence, null);
    }

    public MatrixFindings generate(UUID userId, UUID projectId, boolean benchmarkEvidence, Consumer<String> progress) {
        if (progress != null) progress.accept("collect_comparison_evidence");
        var sources = new ArrayList<MatrixFindings.Source>();
        var references = new ArrayList<MatrixFindings.Reference>();
        var included = papers.list(userId, projectId).stream()
                .filter(paper -> paper.relevanceStatus() == RelevanceStatus.SELECTED)
                .toList();
        var fields = benchmarkEvidence ? BENCHMARK_FIELDS : SUMMARY_FIELDS;
        for (int index = 0; index < included.size() && sources.size() < MAX_SOURCES; index++) {
            var paper = included.get(index);
            var analysis = paper.analysis();
            if (analysis == null) continue;
            int remainingPapers = included.size() - index;
            int paperLimit = sources.size() + Math.max(1, (MAX_SOURCES - sources.size()) / remainingPapers);
            for (String key : fields) {
                var field = analysis.fields().get(key);
                if (field == null || !field.reported()) continue;
                for (var evidence : field.evidence()) {
                    if (sources.size() >= paperLimit || evidence.verificationStatus() == EvidenceVerificationStatus.REJECTED
                            || evidence.text() == null || evidence.text().isBlank()) continue;
                    if (benchmarkEvidence && (evidence.location() == null
                            || !evidence.location().matches("PDF p\\. [1-9][0-9]*"))) continue;
                    String label = "E" + (sources.size() + 1);
                    String scope = analysis.analysisScope() == null ? "UNKNOWN" : analysis.analysisScope().name();
                    var title = paper.paper().title();
                    sources.add(new MatrixFindings.Source(label, title, scope, key,
                            benchmarkEvidence ? "" : field.value(), evidence.text(), paper.paper().id()));
                    String url = evidence.sourceUrl() != null ? evidence.sourceUrl() : paper.paper().sourceUrl();
                    references.add(new MatrixFindings.Reference(label, evidence.id(), title, evidence.text(),
                            evidence.location(), url, evidence.sectionUrl()));
                }
            }
        }
        String analysis = NO_FINDINGS;
        if (!sources.isEmpty()) {
            try {
                var request = new MatrixFindings.Request(sources, benchmarkEvidence);
                var response = progress == null ? ai.writeMatrixFindings(request) : ai.writeMatrixFindings(request, progress);
                if (response == null || response.analysis() == null || response.analysis().isBlank()) {
                    throw new RestClientException("Empty findings");
                }
                analysis = response.analysis();
            } catch (RestClientException ex) {
                if (ex instanceof RestClientResponseException upstream
                        && upstream.getResponseBodyAsString().contains("COMPARE_CITATION_REQUIRED")) {
                    throw new ApiException(ErrorCode.INTERNAL_ERROR,
                            "Key findings did not cite every paper with usable evidence after repair.", HttpStatus.BAD_GATEWAY);
                }
                if (progress != null) {
                    throw new ApiException(ErrorCode.INTERNAL_ERROR, "Could not write key findings.", HttpStatus.BAD_GATEWAY);
                }
                throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Could not write key findings.", ex);
            }
        }
        long omitted = included.size() - sources.stream().map(MatrixFindings.Source::paperId).distinct().count();
        String coverageNote = omitted == 0 ? null : (omitted == 1
                ? "One included paper is not covered by the excerpts available for this summary."
                : omitted + " included papers are not covered by the excerpts available for this summary.");
        var snapshot = new MatrixFindings(analysis, List.copyOf(references), coverageNote);
        if (progress != null) progress.accept("saving_key_findings");
        jdbc.update("""
                INSERT INTO project_matrix_findings(project_id, snapshot) VALUES (?, CAST(? AS jsonb))
                ON CONFLICT (project_id) DO UPDATE SET snapshot = EXCLUDED.snapshot
                """, projectId, encode(snapshot));
        return snapshot;
    }

    private MatrixFindings decode(String value) {
        try {
            return JSON.readValue(value, MatrixFindings.class);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Could not read saved key findings", ex);
        }
    }

    private String encode(MatrixFindings snapshot) {
        try {
            return JSON.writeValueAsString(snapshot);
        } catch (JsonProcessingException ex) {
            throw new IllegalStateException("Could not save key findings", ex);
        }
    }
}
