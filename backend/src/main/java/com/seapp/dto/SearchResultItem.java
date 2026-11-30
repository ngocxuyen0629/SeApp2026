package com.seapp.dto;

import java.math.BigDecimal;

import com.seapp.dto.paper.PaperDto;

public record SearchResultItem(
        PaperDto paper,
        BigDecimal relevanceScore,
        Integer rankPosition,
        Integer citationCount,
        String fullTextSource) {
    public SearchResultItem(PaperDto paper, BigDecimal relevanceScore, Integer rankPosition, Integer citationCount) {
        this(paper, relevanceScore, rankPosition, citationCount, null);
    }

    public SearchResultItem(PaperDto paper, BigDecimal relevanceScore, Integer rankPosition) {
        this(paper, relevanceScore, rankPosition, paper.citationCount());
    }
}
