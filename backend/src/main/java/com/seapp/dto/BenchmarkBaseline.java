package com.seapp.dto;

import com.fasterxml.jackson.annotation.JsonProperty;
import java.util.List;

public record BenchmarkBaseline(String benchmark, String task, List<Measurement> results) {
    public record Measurement(
            @JsonProperty("paper_title") String paperTitle,
            String model,
            String metric,
            String split,
            String protocol,
            String score,
            String unit,
            @JsonProperty("source_url") String sourceUrl,
            Integer page,
            String table,
            String quote,
            @JsonProperty("protocol_source_urls") List<String> protocolSourceUrls
    ) { }
}
