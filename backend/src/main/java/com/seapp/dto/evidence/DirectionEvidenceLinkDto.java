package com.seapp.dto.evidence;

import java.time.Instant;
import java.util.UUID;
import com.seapp.enums.RelationType;

public record DirectionEvidenceLinkDto(
        UUID id,
        UUID directionId,
        String directionTitle,
        RelationType relationshipType,
        String explanation,
        Instant createdAt
) {}
