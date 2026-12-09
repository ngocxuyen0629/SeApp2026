package com.seapp.ai;

import java.util.List;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

/**
 * Contract of the AI service endpoint POST /api/v1/verification/gaps/verify.
 * Verdict values: EVIDENCE_SUPPORTED, UNSUPPORTED, CONTRADICTED, NEEDS_REVIEW.
 */
public final class AiGapVerification {
    private AiGapVerification() {
    }

    public record Request(GapInput gap, List<EvidenceIn> gapEvidence,
            String profileSummary, int maxQueries, int maxPapers, boolean hasDirectionDrafts) {
    }

    public record GapInput(String title, String description, String gapType) {
    }

    public record EvidenceIn(String text, String paperTitle) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Response(List<QueryItem> queries, List<FoundPaper> papers, String verdict,
            String reasoningSummary, List<String> knownLimitations, Boolean insufficientEvidence,
            Assessment novelty, Assessment feasibility, Assessment impact,
            List<Direction> directions, Integer iterations, String stopReason) {
    }

    public record QueryItem(String query, String purpose) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record FoundPaper(String provider, String externalId, String title, Integer year, String venue,
            String doi, String url, String stance, String claim, String quote, Double confidence, Integer pdfPage,
            String location, String sectionUrl) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Assessment(Integer value, String rationale) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Direction(String title, String researchQuestion, String rationale, String method,
            List<String> resources, String contribution, List<String> uncertainties,
            Assessment novelty, Assessment feasibility, Assessment impact) {
    }
}
