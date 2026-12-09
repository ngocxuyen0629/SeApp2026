package com.seapp.dto.verification;

import java.util.List;
import java.util.UUID;

/** Full M6 verification report for one research gap. */
public record GapVerificationReportResponse(
        UUID gapId,
        String gapTitle,
        String gapDescription,
        /** Backend {@code GapType} enum name. */
        String gapType,
        String status,
        String reasoningSummary,
        List<String> knownLimitations,
        boolean insufficientEvidence,
        ScoreAssessmentDto novelty,
        ScoreAssessmentDto feasibility,
        ScoreAssessmentDto impact,
        List<ReportPaperDto> papers,
        List<DirectionReportDto> directions,
        UUID snapshotId,
        List<CitationAnchor> citationAnchors) {
    public record CitationAnchor(String text, List<UUID> evidenceIds) { }
}
