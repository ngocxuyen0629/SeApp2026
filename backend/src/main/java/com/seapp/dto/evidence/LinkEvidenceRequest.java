package com.seapp.dto.evidence;

import java.util.UUID;
import com.seapp.enums.RelationType;
import jakarta.validation.constraints.NotNull;

public record LinkEvidenceRequest(
        @NotNull(message = "Evidence ID không được để trống")
        UUID evidenceId,
        @NotNull(message = "Loại quan hệ không được để trống")
        RelationType relationshipType,
        String explanation
) {}
