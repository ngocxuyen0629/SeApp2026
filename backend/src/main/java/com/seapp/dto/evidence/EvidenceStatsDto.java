package com.seapp.dto.evidence;

import java.util.Map;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;

public record EvidenceStatsDto(
        long totalCount,
        Map<EvidenceVerificationStatus, Long> byStatus,
        Map<EvidenceType, Long> byType
) {}
