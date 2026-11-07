package com.seapp.dto.history;

import java.time.Instant;
import java.util.UUID;
import com.seapp.enums.AgentStepStatus;

public record AgentStepLogDto(
        UUID id,
        String stepName,
        int stepOrder,
        AgentStepStatus status,
        Long executionTimeMs,
        String errorMessage,
        Instant startedAt,
        Instant completedAt
) {}
