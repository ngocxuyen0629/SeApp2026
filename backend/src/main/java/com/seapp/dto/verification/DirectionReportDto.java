package com.seapp.dto.verification;

import java.util.List;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.seapp.entity.ResearchDirection;

/** One proposed research direction inside a verification report. */
public record DirectionReportDto(
        java.util.UUID id,
        String title,
        String researchQuestion,
        String rationale,
        String method,
        List<String> resources,
        String contribution,
        List<String> uncertainties,
        Integer novelty,
        String noveltyRationale,
        Integer feasibility,
        String feasibilityRationale,
        Integer impact,
        String impactRationale,
        String selection,
        Boolean verificationProposal,
        boolean unverifiedDraft,
        List<GapVerificationReportResponse.CitationAnchor> citationAnchors) {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<List<String>> LIST = new TypeReference<>() { };
    private static final TypeReference<List<GapVerificationReportResponse.CitationAnchor>> CITATIONS = new TypeReference<>() { };

    public static DirectionReportDto of(ResearchDirection d) {
        return new DirectionReportDto(
                d.getId(), d.getTitle(),
                d.getResearchQuestion() == null ? null : d.getResearchQuestion().getQuestionText(),
                d.getRationale(), d.getProposedMethod(), list(d.getRequiredDataResources()),
                d.getExpectedContribution(), lines(d.getRemainingUncertainties()),
                score(d.getNoveltyScore()), rationale(d.getScoreMethod(), "novelty"),
                score(d.getFeasibilityScore()), rationale(d.getScoreMethod(), "feasibility"),
                score(d.getImpactScore()), rationale(d.getScoreMethod(), "impact"),
                d.getSelectionStatus() == null ? "PROPOSED" : d.getSelectionStatus().name(),
                isVerificationProposal(d),
                isUnverifiedDraft(d), citationAnchors(d.getScoreMethod()));
    }

    public static boolean isUnverifiedDraft(ResearchDirection d) {
        return Boolean.parseBoolean(rationale(d.getScoreMethod(), "unverifiedDraft"));
    }

    public static boolean isVerificationProposal(ResearchDirection d) {
        return d.getScoreMethod() != null && !"false".equals(rationale(d.getScoreMethod(), "verificationProposal"));
    }

    private static List<GapVerificationReportResponse.CitationAnchor> citationAnchors(String scoreMethodJson) {
        if (scoreMethodJson == null) return List.of();
        try {
            var values = JSON.readTree(scoreMethodJson).path("citationAnchors");
            return values.isArray() ? JSON.convertValue(values, CITATIONS) : List.of();
        } catch (Exception ex) {
            return List.of();
        }
    }

    private static List<String> list(String json) {
        if (json == null || json.isBlank()) return List.of();
        try {
            return JSON.readValue(json, LIST);
        } catch (Exception ex) {
            return List.of();
        }
    }

    private static List<String> lines(String text) {
        if (text == null || text.isBlank()) return List.of();
        return List.of(text.split("\\r?\\n"));
    }

    private static Integer score(java.math.BigDecimal value) {
        return value == null ? null : value.intValue();
    }

    private static String rationale(String scoreMethodJson, String key) {
        if (scoreMethodJson == null) return "";
        try {
            Object v = JSON.readValue(scoreMethodJson,
                    new TypeReference<java.util.Map<String, Object>>() { }).get(key);
            return v == null ? "" : String.valueOf(v);
        } catch (Exception ex) {
            return "";
        }
    }
}
