package com.seapp.service;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;
import org.springframework.web.server.ResponseStatusException;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.seapp.client.AiServiceClient;
import com.seapp.dto.paper.MatrixFindings;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.RelevanceStatus;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class MatrixFindingsService {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int MAX_SOURCES = 60;
    private static final String NO_FINDINGS = "Not enough cited evidence to summarize this comparison.";
    private final PaperService papers;
    private final AiServiceClient ai;
    private final JdbcTemplate jdbc;

    public MatrixFindings load(UUID projectId) {
        return jdbc.query("SELECT snapshot::text FROM project_matrix_findings WHERE project_id = ?",
                (result, row) -> decode(result.getString(1)), projectId).stream().findFirst().orElse(null);
    }

    public MatrixFindings generate(UUID userId, UUID projectId, boolean benchmarkEvidence) {
        var sources = new ArrayList<MatrixFindings.Source>();
        var references = new ArrayList<MatrixFindings.Reference>();
        for (var paper : papers.list(userId, projectId)) {
            var analysis = paper.analysis();
            if (paper.relevanceStatus() != RelevanceStatus.SELECTED || analysis == null) continue;
            var fields = benchmarkEvidence ? List.of("main_findings", "evaluation_metrics", "methodology")
                    : PaperAnalysisService.FIELDS;
            for (String key : fields) {
                var field = analysis.fields().get(key);
                if (field == null || !field.reported()) continue;
                for (var evidence : field.evidence()) {
                    if (sources.size() >= MAX_SOURCES || evidence.verificationStatus() == EvidenceVerificationStatus.REJECTED
                            || evidence.text() == null || evidence.text().isBlank()) continue;
                    if (benchmarkEvidence && (evidence.location() == null
                            || !evidence.location().matches("PDF p\\. [1-9][0-9]*"))) continue;
                    String label = "E" + (sources.size() + 1);
                    String scope = analysis.analysisScope() == null ? "UNKNOWN" : analysis.analysisScope().name();
                    var title = paper.paper().title();
                    sources.add(new MatrixFindings.Source(label, title, scope, key,
                            benchmarkEvidence ? "" : field.value(), evidence.text()));
                    String url = evidence.sourceUrl() != null ? evidence.sourceUrl() : paper.paper().sourceUrl();
                    references.add(new MatrixFindings.Reference(label, evidence.id(), title, evidence.text(), evidence.location(), url));
                }
            }
        }
        String analysis = NO_FINDINGS;
        if (!sources.isEmpty()) {
            try {
                var response = ai.writeMatrixFindings(new MatrixFindings.Request(sources, benchmarkEvidence));
                if (response == null || response.analysis() == null || response.analysis().isBlank()) {
                    throw new RestClientException("Empty findings");
                }
                analysis = response.analysis();
            } catch (RestClientException ex) {
                throw new ResponseStatusException(HttpStatus.BAD_GATEWAY, "Could not write key findings.", ex);
            }
        }
        var snapshot = new MatrixFindings(analysis, List.copyOf(references));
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
