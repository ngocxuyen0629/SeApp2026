package com.seapp.ai;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

/**
 * Contract of the AI service endpoint POST /api/v1/papers/analyze.
 * Field keys: research_problem, research_objective, target_context, methodology,
 * dataset_or_sample, evaluation_metrics, main_findings, limitations, future_work.
 * A field the paper does not report comes back with a null/blank value.
 */
public final class AiPaperAnalysis {
    private AiPaperAnalysis() {
    }

    public record Request(UUID paperId, String title, String abstractText, List<String> authors,
            Integer year, String venue, String doi, String fullText, String sourceUrl, boolean allowFullText,
            String scope, byte[] pdfBase64, boolean readPdfTables) {
    }

    /** {@code scope} is what the AI service really used (METADATA / ABSTRACT / FULL_TEXT). */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Response(Map<String, Field> fields, Double confidence, String scope, String pdfSha256) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Field(String value, List<String> items, List<Quote> evidence, Double confidence) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Quote(String text, String location, String sectionUrl, String sourceUrl) {
    }
}
