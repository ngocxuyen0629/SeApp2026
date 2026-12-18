package com.seapp.dto;

import com.seapp.enums.SearchStatus;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * Lightweight view of a literature search for list endpoints.
 * Returned instead of the JPA entity so lazy relations (project, problemProfile)
 * are never serialized outside the transaction.
 */
public record LiteratureSearchSummary(
        UUID id,
        UUID projectId,
        UUID problemProfileId,
        String provider,
        String query,
        SearchStatus status,
        int resultCount,
        String errorMessage,
        Instant startedAt,
        Instant completedAt,
        Instant createdAt,
        boolean benchmarkSearch,
        boolean afterClarification,
        List<String> benchmarks,
        boolean pdfScreened,
        List<QueryAttempt> queryAttempts
) {}
