package com.seapp.dto;

import java.math.BigDecimal;

public record SearchResultItem(
        PaperResponse paper,
        BigDecimal relevanceScore,
        Integer rankPosition
) {}