package com.seapp.ai;

import java.util.List;
import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;

/**
 * Contract of the AI service endpoint POST /api/v1/verification/gaps/verify.
 * Verdict values: EVIDENCE_SUPPORTED, UNSUPPORTED, CONTRADICTED, NEEDS_REVIEW.
 */
public final class AiGapVerification {
    private AiGapVerification() {
    }

    public record Request(GapInput gap, List<EvidenceIn> gapEvidence,
            String profileSummary, int maxQueries, int maxPapers, boolean hasDirectionDrafts,
            List<ExistingDirection> existingDirections, List<String> discoveryQuestions) {
        public Request(GapInput gap, List<EvidenceIn> gapEvidence,
                String profileSummary, int maxQueries, int maxPapers, boolean hasDirectionDrafts,
                List<ExistingDirection> existingDirections) {
            this(gap, gapEvidence, profileSummary, maxQueries, maxPapers, hasDirectionDrafts,
                    existingDirections, List.of());
        }
    }

    public record ExistingDirection(String title, String researchQuestion, String method) {
    }

    public record GapInput(String title, String description, String gapType) {
    }

    public record EvidenceIn(String text, String paperTitle, UUID evidenceId) {
    }

    public record CitationAnchor(String text, List<String> evidenceIds) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Response(List<QueryItem> queries, List<FoundPaper> papers, String verdict,
            String reasoningSummary, List<String> knownLimitations, Boolean insufficientEvidence,
            Assessment novelty, Assessment feasibility, Assessment impact,
            List<Direction> directions, Integer iterations, String stopReason, List<CitationAnchor> citationAnchors) {
        public Response(List<QueryItem> queries, List<FoundPaper> papers, String verdict,
                String reasoningSummary, List<String> knownLimitations, Boolean insufficientEvidence,
                Assessment novelty, Assessment feasibility, Assessment impact,
                List<Direction> directions, Integer iterations, String stopReason) {
            this(queries, papers, verdict, reasoningSummary, knownLimitations, insufficientEvidence,
                    novelty, feasibility, impact, directions, iterations, stopReason, List.of());
        }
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
            Assessment novelty, Assessment feasibility, Assessment impact, List<CitationAnchor> citationAnchors) {
        public Direction(String title, String researchQuestion, String rationale, String method,
                List<String> resources, String contribution, List<String> uncertainties,
                Assessment novelty, Assessment feasibility, Assessment impact) {
            this(title, researchQuestion, rationale, method, resources, contribution, uncertainties,
                    novelty, feasibility, impact, List.of());
        }
    }
}
