package com.seapp.dto.paper;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.seapp.enums.AnalysisScope;
import com.seapp.enums.ExtractionStatus;
import com.seapp.enums.ReviewStatus;

public record PaperAnalysisDto(
        UUID id,
        int version,
        ExtractionStatus extractionStatus,
        ReviewStatus reviewStatus,
        AnalysisScope analysisScope,
        BigDecimal confidence,
        Instant createdAt,
        /** Keyed by field name, see PaperAnalysisService.FIELDS. */
        Map<String, AnalysisFieldDto> fields) {
}
