package com.seapp.dto;

import com.seapp.enums.ReadingStatus;
import com.seapp.enums.RelevanceStatus;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

public record ProjectPaperResponse(
        UUID id,
        UUID projectId,
        PaperResponse paper,
        RelevanceStatus relevanceStatus,
        ReadingStatus readingStatus,
        BigDecimal relevanceScore,
        String userNote,
        Instant addedAt,
        Instant reviewedAt
) {}