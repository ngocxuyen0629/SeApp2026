package com.seapp.dto.gap;

import java.time.Instant;
import java.util.UUID;

import com.seapp.dto.verification.DirectionReportDto;
import com.seapp.enums.DirectionStatus;

public record DirectionDto(
        UUID id,
        UUID gapId,
        UUID researchQuestionId,
        String title,
        String problemStatement,
        String rationale,
        String proposedMethod,
        DirectionStatus selectionStatus,
        Instant selectedAt,
        Instant createdAt,
        DirectionReportDto details) {
}
