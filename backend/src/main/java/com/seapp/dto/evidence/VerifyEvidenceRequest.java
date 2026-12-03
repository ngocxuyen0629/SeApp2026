package com.seapp.dto.evidence;

import java.math.BigDecimal;
import com.seapp.enums.EvidenceVerificationStatus;
import jakarta.validation.constraints.NotNull;

public record VerifyEvidenceRequest(
        @NotNull(message = "Review status is required.")
        EvidenceVerificationStatus status,
        BigDecimal confidenceScore
) {}
