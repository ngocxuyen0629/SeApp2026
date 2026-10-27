package com.seapp.dto.workflow;

import java.time.Instant;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.JourneyStatus;

public record StageProgressDto(
        JourneyStage stage,
        JourneyStatus status,
        String completionNote,
        Instant startedAt,
        Instant completedAt,
        boolean isUnlocked,
        boolean canComplete,
        String guardReason
) {}
