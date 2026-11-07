package com.seapp.dto.evidence;

import java.math.BigDecimal;
import com.seapp.enums.EvidenceVerificationStatus;
import jakarta.validation.constraints.NotNull;

public record VerifyEvidenceRequest(
        @NotNull(message = "Trạng thái thẩm định không được để trống")
        EvidenceVerificationStatus status,
        BigDecimal confidenceScore
) {}
