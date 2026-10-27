package com.seapp.dto.evidence;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;

public record EvidenceDetailDto(
        UUID id,
        UUID projectId,
        UUID paperId,
        String paperTitle,
        String paperDoi,
        String paperSourceUrl,
        UUID documentId,
        UUID chunkId,
        String evidenceText,
        Map<String, Object> sourceLocation,
        EvidenceType evidenceType,
        EvidenceOrigin originType,
        EvidenceVerificationStatus verificationStatus,
        BigDecimal confidenceScore,
        Instant createdAt,
        List<GapEvidenceLinkDto> gapLinks,
        List<DirectionEvidenceLinkDto> directionLinks
) {}
