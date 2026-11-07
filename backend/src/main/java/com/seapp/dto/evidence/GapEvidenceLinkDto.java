package com.seapp.dto.evidence;

import java.time.Instant;
import java.util.UUID;
import com.seapp.enums.RelationType;

public record GapEvidenceLinkDto(
        UUID id,
        UUID gapId,
        String gapTitle,
        RelationType relationshipType,
        String explanation,
        Instant createdAt
) {}
