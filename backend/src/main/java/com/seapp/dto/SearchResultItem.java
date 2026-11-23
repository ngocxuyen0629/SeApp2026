package com.seapp.dto;

import java.math.BigDecimal;

import com.seapp.dto.paper.PaperDto;

public record SearchResultItem(
        PaperDto paper,
        BigDecimal relevanceScore,
        Integer rankPosition,
        Integer citationCount) {
    public SearchResultItem(PaperDto paper, BigDecimal relevanceScore, Integer rankPosition) {
        this(paper, relevanceScore, rankPosition, paper.citationCount());
    }
}
