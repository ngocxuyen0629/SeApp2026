package com.seapp.dto.evidence;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;

public record EvidenceSummaryDto(
        UUID id,
        UUID projectId,
        UUID paperId,
        String paperTitle,
        String paperDoi,
        UUID documentId,
        UUID chunkId,
        String evidenceText,
        Map<String, Object> sourceLocation,
        EvidenceType evidenceType,
        EvidenceOrigin originType,
        EvidenceVerificationStatus verificationStatus,
        BigDecimal confidenceScore,
        Instant createdAt,
        int gapLinksCount,
        int directionLinksCount
) {}
