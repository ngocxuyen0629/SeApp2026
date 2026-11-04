package com.seapp.dto.gap;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import tools.jackson.databind.JsonNode;
import com.seapp.enums.GapOrigin;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.RelationType;

public record GapDto(
        UUID id,
        String title,
        String description,
        GapType gapType,
        GapOrigin claimOrigin,
        GapVerificationStatus verificationStatus,
        String reasoningSummary,
        List<String> knownLimitations,
        JsonNode verificationBrief,
        List<EvidenceLinkDto> evidenceLinks,
        List<QuestionDto> questions,
        List<DirectionDto> directions,
        Instant reviewedAt,
        Instant createdAt) {

    public record EvidenceLinkDto(UUID evidenceId, RelationType relation, String explanation) {
    }

    public record QuestionDto(UUID id, String text, String rationale) {
    }

    public record DirectionDto(UUID id, String title) {
    }
}
