package com.seapp.dto.verification;

import java.util.List;
import java.util.UUID;

/** Full M6 verification report for one research gap. */
public record GapVerificationReportResponse(
        UUID gapId,
        String gapTitle,
        String gapDescription,
        String status,
        String reasoningSummary,
        List<String> knownLimitations,
        boolean insufficientEvidence,
        ScoreAssessmentDto novelty,
        ScoreAssessmentDto feasibility,
        ScoreAssessmentDto impact,
        List<ReportPaperDto> papers,
        List<DirectionReportDto> directions) {
}
