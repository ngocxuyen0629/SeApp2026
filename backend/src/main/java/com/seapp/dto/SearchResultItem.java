package com.seapp.dto;

import java.math.BigDecimal;

import com.seapp.dto.paper.PaperDto;

public record SearchResultItem(
        PaperDto paper,
        BigDecimal relevanceScore,
        Integer rankPosition) {
}
