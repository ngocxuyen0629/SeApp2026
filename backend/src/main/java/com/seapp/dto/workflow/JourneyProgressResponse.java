package com.seapp.dto.workflow;

import java.util.List;
import com.seapp.enums.JourneyStage;

public record JourneyProgressResponse(
        JourneyStage currentStage,
        int overallProgressPercentage,
        List<StageProgressDto> stages,
        String nextActionHint
) {}
