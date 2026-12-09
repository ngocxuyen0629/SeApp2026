package com.seapp.dto.paper;

import java.math.BigDecimal;
import java.util.UUID;

import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;

/** An excerpt backing a claim, with enough source info to trace it back to the paper. */
public record EvidenceDto(
        UUID id,
        String field,
        String text,
        String location,
        EvidenceType type,
        EvidenceOrigin origin,
        EvidenceVerificationStatus verificationStatus,
        BigDecimal confidence,
        UUID paperId,
        String paperTitle,
        String sourceUrl,
        String doi,
        String claim,
        String quote,
        String sectionUrl) {
}
