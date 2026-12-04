package com.seapp.dto;

public record LeaderboardEntry(String entry, String sourceUrl, String evaluationPaperUrl, String referencePaperUrl,
                               boolean paperFiltered) {}
