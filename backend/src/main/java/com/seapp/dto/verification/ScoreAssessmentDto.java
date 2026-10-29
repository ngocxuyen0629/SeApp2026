package com.seapp.dto.verification;

import com.seapp.ai.AiGapVerification;

public record ScoreAssessmentDto(Integer value, String rationale) {
    public static ScoreAssessmentDto of(AiGapVerification.Assessment a) {
        if (a == null) return null;
        return new ScoreAssessmentDto(a.value(), a.rationale());
    }
}
