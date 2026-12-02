package com.seapp.dto.project;

import com.seapp.enums.JourneyStatus;
import jakarta.validation.constraints.NotNull;

public record UpdateStageRequest(
        @NotNull(message = "Step status is required.")
        JourneyStatus status,

        String completionNote) {
}
