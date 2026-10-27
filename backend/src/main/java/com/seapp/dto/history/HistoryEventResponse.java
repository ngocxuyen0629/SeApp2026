package com.seapp.dto.history;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import com.seapp.enums.JourneyStage;

public record HistoryEventResponse(
        UUID id,
        Instant timestamp,
        String actor,
        JourneyStage stage,
        String title,
        String detail,
        Map<String, Object> metadata
) {}
