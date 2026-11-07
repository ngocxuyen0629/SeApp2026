package com.seapp.dto.project;

import java.time.Instant;
import java.util.UUID;

import com.seapp.enums.JourneyStage;
import com.seapp.enums.JourneyStatus;

public record StageResponse(
        UUID id,
        JourneyStage stage,
        JourneyStatus status,
        String completionNote,
        Instant startedAt,
        Instant completedAt) {
}
