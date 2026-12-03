package com.seapp.dto.paper;

import java.util.List;
import java.util.UUID;

import jakarta.validation.constraints.NotNull;

public record BenchmarkSuggestionDto(List<Item> suggestions, boolean searched) {
    public record Item(UUID id, String name, String originalPaperUrl, String reason,
                       boolean added, boolean dataVerified, boolean metricVerified) {}
    public record AddRequest(@NotNull UUID suggestionId) {}

    public record Candidate(String name, String originalPaperUrl, String reason, Evidence evidence) {}
    public record Evidence(Quote task, Quote data, Quote metric) {}
    public record Quote(String url, String quote) {}
    public record Verified(UUID id, Candidate candidate) {
        public Item item(boolean added) {
            var evidence = candidate.evidence();
            return new Item(id, candidate.name(), candidate.originalPaperUrl(), candidate.reason(), added,
                    evidence.data() != null, evidence.metric() != null);
        }
    }
}
