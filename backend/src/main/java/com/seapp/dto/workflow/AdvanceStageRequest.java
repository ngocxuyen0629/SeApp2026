package com.seapp.dto.workflow;

import com.seapp.enums.JourneyStage;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

public record AdvanceStageRequest(
        @NotNull(message = "Stage không được để trống")
        JourneyStage stage,

        @Size(max = 1000, message = "Ghi chú hoàn thành không quá 1000 ký tự")
        String completionNote
) {}
