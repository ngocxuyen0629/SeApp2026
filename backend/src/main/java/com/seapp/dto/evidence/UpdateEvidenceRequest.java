package com.seapp.dto.evidence;

import com.seapp.enums.EvidenceType;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.util.Map;

public record UpdateEvidenceRequest(
        @NotBlank(message = "Nội dung bằng chứng không được để trống")
        String evidenceText,
        @NotNull(message = "Loại bằng chứng không được để trống")
        EvidenceType evidenceType,
        Map<String, Object> sourceLocation
) {}
