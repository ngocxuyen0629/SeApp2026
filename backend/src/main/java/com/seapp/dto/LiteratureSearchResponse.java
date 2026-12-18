package com.seapp.dto;

import com.seapp.enums.SearchStatus;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

public record LiteratureSearchResponse(
        UUID id,
        UUID projectId,
        String query,
        SearchStatus status,
        int resultCount,
        List<SearchResultItem> results,
        Instant createdAt,
        Instant completedAt,
        List<BenchmarkSota> benchmarkSota,
        List<BenchmarkBaseline> benchmarkBaselines,
        Integer unverifiedCount,
        List<LeaderboardEntry> leaderboardEntries,
        List<QueryAttempt> queryAttempts
) {
    public LiteratureSearchResponse(UUID id, UUID projectId, String query, SearchStatus status, int resultCount,
            List<SearchResultItem> results, Instant createdAt, Instant completedAt,
            List<BenchmarkSota> benchmarkSota, List<BenchmarkBaseline> benchmarkBaselines) {
        this(id, projectId, query, status, resultCount, results, createdAt, completedAt, benchmarkSota, benchmarkBaselines, null, null, null);
    }

    public LiteratureSearchResponse(UUID id, UUID projectId, String query, SearchStatus status, int resultCount,
            List<SearchResultItem> results, Instant createdAt, Instant completedAt) {
        this(id, projectId, query, status, resultCount, results, createdAt, completedAt, null, null);
    }
}
