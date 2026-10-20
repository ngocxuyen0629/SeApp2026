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
        Instant completedAt
) {}