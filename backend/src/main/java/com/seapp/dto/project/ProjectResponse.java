package com.seapp.dto.project;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import com.seapp.enums.JourneyStage;
import com.seapp.enums.ProjectStatus;

public record ProjectResponse(
        UUID id,
        String title,
        String originalIdea,
        String domain,
        JourneyStage currentStage,
        ProjectStatus status,
        int paperCount,
        int gapCount,
        List<StageResponse> stages,
        boolean automaticSearchRequested,
        Instant createdAt,
        Instant updatedAt) {
}
