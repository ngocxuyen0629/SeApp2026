package com.seapp.dto.evidence;

import com.seapp.enums.EvidenceType;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.util.Map;
import java.util.UUID;

public record CreateEvidenceRequest(
        UUID paperId,
        UUID documentId,
        UUID chunkId,
        @NotBlank(message = "Nội dung bằng chứng không được để trống")
        String evidenceText,
        Map<String, Object> sourceLocation,
        @NotNull(message = "Loại bằng chứng không được để trống")
        EvidenceType evidenceType
) {}
