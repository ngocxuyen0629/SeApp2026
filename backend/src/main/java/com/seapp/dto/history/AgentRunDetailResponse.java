package com.seapp.dto.history;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import com.seapp.enums.AgentRunStatus;

public record AgentRunDetailResponse(
        UUID id,
        UUID projectId,
        String workflowType,
        String currentStep,
        AgentRunStatus status,
        int iterationCount,
        int maxIterations,
        String inputReference,
        String outputReference,
        String stopReason,
        String errorSummary,
        Instant startedAt,
        Instant completedAt,
        Instant createdAt,
        List<AgentStepLogDto> steps
) {}
