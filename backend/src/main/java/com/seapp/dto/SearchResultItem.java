package com.seapp.dto;

import java.math.BigDecimal;

import com.seapp.dto.paper.PaperDto;

public record SearchResultItem(
        PaperDto paper,
        BigDecimal relevanceScore,
        Integer rankPosition,
        Integer citationCount,
        String fullTextSource,
        PdfEvidence pdfEvidence,
        String pdfFailure,
        LeaderboardEvidence leaderboardEvidence) {
    public record PdfEvidence(String excerpt, String url, Integer page) {}
    public record LeaderboardEvidence(String entry, String paperUrl, String sourceUrl, String relation) {}

    public SearchResultItem(PaperDto paper, BigDecimal relevanceScore, Integer rankPosition, Integer citationCount,
                            String fullTextSource) {
        this(paper, relevanceScore, rankPosition, citationCount, fullTextSource, null, null, null);
    }
    public SearchResultItem(PaperDto paper, BigDecimal relevanceScore, Integer rankPosition, Integer citationCount) {
        this(paper, relevanceScore, rankPosition, citationCount, null);
    }

    public SearchResultItem(PaperDto paper, BigDecimal relevanceScore, Integer rankPosition) {
        this(paper, relevanceScore, rankPosition, paper.citationCount());
    }
}
