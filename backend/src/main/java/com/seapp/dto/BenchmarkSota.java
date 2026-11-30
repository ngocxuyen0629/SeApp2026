package com.seapp.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

public record BenchmarkSota(
        String benchmark,
        String task,
        @JsonProperty("origin_title") String originTitle,
        @JsonProperty("origin_url") String originUrl,
        String status,
        boolean partial,
        List<Window> windows,
        List<Measurement> results,
        @JsonProperty("ranking_scope") String rankingScope,
        @JsonProperty("visual_observations") List<VisualObservation> visualObservations
) {
    public record Window(String start, String end) { }

    public record VisualObservation(
            @JsonProperty("paper_title") String paperTitle,
            @JsonProperty("source_url") String sourceUrl,
            int page, String model, String metric, String score, String unit, String protocol
    ) { }

    public record Measurement(
            @JsonProperty("paper_title") String paperTitle,
            @JsonProperty("source_url") String sourceUrl,
            Integer page,
            @JsonProperty("publication_date") String publicationDate,
            @JsonProperty("cites_origin") boolean citesOrigin,
            String model,
            String metric,
            String split,
            String protocol,
            String score,
            String unit,
            String direction,
            String quote,
            @JsonProperty("protocol_quote") String protocolQuote,
            int rank,
            @JsonProperty("submission_month") String submissionMonth,
            @JsonProperty("protocol_source_urls") List<String> protocolSourceUrls
    ) { }
}
