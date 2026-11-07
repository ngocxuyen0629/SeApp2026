package com.seapp.dto.gap;

import com.seapp.enums.DirectionStatus;

import jakarta.validation.constraints.NotNull;

public record SelectDirectionRequest(@NotNull DirectionStatus selectionStatus) {
}
