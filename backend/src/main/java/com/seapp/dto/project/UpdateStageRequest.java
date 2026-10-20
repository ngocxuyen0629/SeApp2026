package com.seapp.dto.project;

import com.seapp.enums.JourneyStatus;
import jakarta.validation.constraints.NotNull;

public record UpdateStageRequest(
        @NotNull(message = "Trạng thái giai đoạn không được để trống")
        JourneyStatus status,

        String completionNote) {
}
