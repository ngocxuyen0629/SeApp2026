package com.seapp.dto.paper;

import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;

import jakarta.validation.constraints.NotNull;

public record BenchmarkSuggestionDto(List<Item> suggestions, boolean searched) {
    public record Item(UUID id, String name, String originalPaperUrl, String reason,
                        boolean added, boolean dataVerified, boolean metricVerified, Origin origin, String paperQuery) {}
    public record AddRequest(@NotNull UUID suggestionId) {}

    public record Candidate(String name, String originalPaperUrl, String reason, Evidence evidence, Origin origin,
                            String paperQuery) {
        public Candidate(String name, String originalPaperUrl, String reason, Evidence evidence) {
            this(name, originalPaperUrl, reason, evidence, null, null);
        }

        public Candidate(String name, String originalPaperUrl, String reason, Evidence evidence, Origin origin) {
            this(name, originalPaperUrl, reason, evidence, origin, null);
        }
    }
    public record Origin(String title, String url, String openalexId) {
        public Origin(String title, String url) { this(title, url, null); }
    }

    public static String paperQuery(String name, Origin origin) {
        String term = "\"" + name.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
        String search = List.of("evaluate", "evaluation", "results", "success rate", "accuracy", "outperform").stream()
                .map(cue -> term + "~14~\"" + cue + "\"")
                .collect(Collectors.joining(" OR "));
        String id = origin == null ? null : origin.openalexId();
        return id != null && id.matches("W[0-9]+") ? search + " cites:" + id : search;
    }
    public record Evidence(Quote task, Quote data, Quote metric) {}
    public record Quote(String url, String quote) {}
    public record Verified(UUID id, Candidate candidate) {
        public Item item(boolean added) {
            var evidence = candidate.evidence();
            return new Item(id, candidate.name(), candidate.originalPaperUrl(), candidate.reason(), added,
                    evidence.data() != null, evidence.metric() != null, candidate.origin(),
                    candidate.paperQuery() == null ? paperQuery(candidate.name(), candidate.origin()) : candidate.paperQuery());
        }
    }
}
