package com.seapp.dto.workflow;

import com.seapp.enums.JourneyStage;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

public record AdvanceStageRequest(
        @NotNull(message = "Step is required.")
        JourneyStage stage,

        @Size(max = 1000, message = "Completion note must be at most 1000 characters.")
        String completionNote
) {}
