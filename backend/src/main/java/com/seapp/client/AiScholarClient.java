package com.seapp.client;

import com.seapp.dto.PaperMetadata;
import com.seapp.dto.BenchmarkBaseline;
import com.seapp.dto.BenchmarkSota;
import com.seapp.dto.paper.PaperPdfDto.BenchmarkSuggestion;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.seapp.dto.paper.CitationNeighborhood;
import com.seapp.dto.paper.BenchmarkSuggestionDto.Candidate;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.ObjectMapper;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * Calls the Python AI service for scholarly source integration
 * (OpenAlex / Semantic Scholar). The AI service owns fetch + normalize;
 * this backend owns persistence, auth and orchestration.
 */
@Component
public class AiScholarClient {

    private final RestClient restClient;
    private final RestClient benchmarkClient;
    private final RestClient benchmarkStreamClient;
    private final RestClient uploadClient;
    private final RestClient suggestionsClient;
    private final RestClient citationClient;

    public AiScholarClient(@Value("${seapp.ai.base-url:http://localhost:8000}") String baseUrl,
                           @Value("${seapp.ai.timeout-seconds:120}") int timeoutSeconds,
                           @Value("${seapp.ai.service-key:}") String serviceKey) {
        this.restClient = RestClient.builder()
                .baseUrl(baseUrl)
                .requestFactory(requestFactory(Math.max(1, timeoutSeconds)))
                .build();
        this.benchmarkClient = restClient.mutate().requestFactory(requestFactory(260))
                .defaultHeader("X-Service-Key", serviceKey).build();
        this.benchmarkStreamClient = benchmarkClient.mutate().requestFactory(requestFactory(30)).build();
        this.uploadClient = benchmarkClient.mutate().requestFactory(requestFactory(100)).build();
        this.suggestionsClient = benchmarkClient.mutate().requestFactory(requestFactory(15)).build();
        this.citationClient = benchmarkClient.mutate().requestFactory(requestFactory(25)).build();
    }

    private static SimpleClientHttpRequestFactory requestFactory(int readTimeoutSeconds) {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(readTimeoutSeconds));
        return factory;
    }

    public record BenchmarkUpload(
            Metadata metadata,
            @JsonProperty("read_status") String readStatus,
            @JsonProperty("full_text") String fullText,
            BenchmarkSota evidence,
            @JsonProperty("review_reasons") List<String> reviewReasons) {
        public record Metadata(String title, String doi, @JsonProperty("arxiv_id") String arxivId) {}
    }

    public BenchmarkUpload benchmarkUpload(String benchmark, byte[] pdf) {
        return uploadClient.post()
                .uri("/api/v1/papers/benchmark-upload?benchmark={benchmark}", benchmark)
                .contentType(MediaType.APPLICATION_PDF)
                .body(pdf)
                .retrieve().body(BenchmarkUpload.class);
    }

    public List<BenchmarkSuggestion> benchmarkSuggestions(byte[] pdf) {
        return suggestionsClient.post()
                .uri("/api/v1/papers/benchmark-suggestions")
                .contentType(MediaType.APPLICATION_PDF)
                .body(pdf)
                .retrieve().body(new ParameterizedTypeReference<List<BenchmarkSuggestion>>() {});
    }

    public List<Candidate> profileBenchmarkSuggestions(Map<?, ?> fields) {
        return benchmarkClient.post().uri("/api/v1/papers/profile-benchmark-suggestions")
                .body(Map.of("fields", fields))
                .retrieve().body(new ParameterizedTypeReference<List<Candidate>>() {});
    }

    public record BenchmarkResults(List<PaperMetadata> candidates, List<String> verified,
                                   List<String> ranked, List<BenchmarkSota> sota, List<BenchmarkBaseline> baselines) {
        public BenchmarkResults(List<PaperMetadata> candidates, List<String> verified, List<String> ranked,
                                List<BenchmarkSota> sota) {
            this(candidates, verified, ranked, sota, null);
        }

        public BenchmarkResults(List<PaperMetadata> candidates, List<String> verified, List<String> ranked) {
            this(candidates, verified, ranked, List.of());
        }
    }

    public record BenchmarkChoice(Map<String, Object> plan, String query, String scope, boolean survey,
                                  Map<String, Object> fields) {
        public BenchmarkChoice(Map<String, Object> plan, String query, String scope, boolean survey) {
            this(plan, query, scope, survey, null);
        }
    }

    public List<BenchmarkChoice> discoverBenchmarks(String query, String originalIdea, Map<?, ?> fields,
                                                     LocalDate profileCutoff) {
        return benchmarkClient.post().uri("/api/v1/papers/benchmark-options")
                .body(benchmarkRequest(query, originalIdea, fields, null, profileCutoff, 20, null))
                .retrieve().body(new ParameterizedTypeReference<List<BenchmarkChoice>>() {});
    }

    public BenchmarkResults benchmarkSearch(String query, String originalIdea, Map<?, ?> fields,
                                            LocalDate fromPublicationDate, int limit, UUID runId) {
        return benchmarkSearch(query, originalIdea, fields, fromPublicationDate, null, limit, runId);
    }

    public BenchmarkResults benchmarkSearch(String query, String originalIdea, Map<?, ?> fields,
                                            LocalDate fromPublicationDate, LocalDate profileFromPublicationDate,
                                            int limit, UUID runId) {
        return benchmarkClient.post().uri("/api/v1/papers/benchmark-search")
                .body(benchmarkRequest(query, originalIdea, fields, fromPublicationDate, profileFromPublicationDate, limit, runId))
                .retrieve().body(BenchmarkResults.class);
    }

    public record BenchmarkSnapshot(String status, BenchmarkResults result) { }

    public BenchmarkResults streamBenchmarkSearch(String query, String originalIdea, Map<?, ?> fields,
                                                   LocalDate cutoff, LocalDate profileCutoff, int limit, UUID runId,
                                                   ObjectMapper json, Consumer<BenchmarkResults> onProgress) {
        return streamBenchmarkSearch(query, originalIdea, fields, cutoff, profileCutoff, limit, runId, null,
                json, onProgress);
    }

    public BenchmarkResults streamBenchmarkSearch(String query, String originalIdea, Map<?, ?> fields,
                                                   LocalDate cutoff, LocalDate profileCutoff, int limit, UUID runId,
                                                   BenchmarkChoice selection, ObjectMapper json,
                                                   Consumer<BenchmarkResults> onProgress) {
        var body = benchmarkRequest(query, originalIdea, fields, cutoff, profileCutoff, limit, runId);
        if (selection != null) body.put("selection", selection);
        return benchmarkStreamClient.post().uri("/api/v1/papers/benchmark-search/stream")
                .body(body)
                .exchange((request, response) -> {
                    if (!response.getStatusCode().is2xxSuccessful()) {
                        throw new RestClientException("Benchmark stream returned " + response.getStatusCode());
                    }
                    try (var reader = new BufferedReader(new InputStreamReader(response.getBody(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = reader.readLine()) != null) {
                            var snapshot = json.readValue(line, BenchmarkSnapshot.class);
                            if ("completed".equals(snapshot.status()) && snapshot.result() != null) return snapshot.result();
                            if ("running".equals(snapshot.status()) && snapshot.result() != null) onProgress.accept(snapshot.result());
                        }
                    }
                    throw new RestClientException("Benchmark stream ended before completion");
                });
    }

    private Map<String, Object> benchmarkRequest(String query, String originalIdea, Map<?, ?> fields,
                                                  LocalDate fromPublicationDate, LocalDate profileFromPublicationDate,
                                                  int limit, UUID runId) {
        Map<String, Object> body = new LinkedHashMap<>();
        body.put("query", query);
        body.put("originalIdea", originalIdea == null ? "" : originalIdea);
        body.put("fields", fields);
        body.put("limit", limit);
        body.put("runId", runId);
        if (fromPublicationDate != null) body.put("fromPublicationDate", fromPublicationDate.toString());
        if (profileFromPublicationDate != null) body.put("profileFromPublicationDate", profileFromPublicationDate.toString());
        return body;
    }

    public List<PaperMetadata> search(String provider, String query, int perPage, int page) {
        return search(provider, query, perPage, page, null, false, false, null);
    }

    public List<PaperMetadata> search(String provider, String query, int perPage, int page,
                                     LocalDate fromPublicationDate, boolean newest) {
        return search(provider, query, perPage, page, fromPublicationDate, newest, false, null);
    }

    public List<PaperMetadata> search(String provider, String query, int perPage, int page,
                                     LocalDate fromPublicationDate, boolean newest, boolean mostCited, Integer minCitations) {
        PaperMetadata[] arr = restClient.get()
                .uri(b -> {
                    b.path("/api/v1/papers/search")
                        .queryParam("q", query)
                        .queryParam("provider", normalizeProvider(provider))
                        .queryParam("per_page", perPage > 0 ? perPage : 100)
                        .queryParam("page", page > 0 ? page : 1);
                    if (fromPublicationDate != null) b.queryParam("from_publication_date", fromPublicationDate);
                    if (newest) b.queryParam("newest", true);
                    if (mostCited) b.queryParam("most_cited", true);
                    if (minCitations != null) b.queryParam("min_citations", minCitations);
                    return b.build();
                })
                .retrieve()
                .body(PaperMetadata[].class);
        return arr == null ? List.of() : List.of(arr);
    }

    public PaperMetadata getWork(String provider, String externalId) {
        return restClient.get()
                .uri(b -> b.path("/api/v1/papers/{provider}/{id}")
                        .build(normalizeProvider(provider), externalId))
                .retrieve()
                .body(PaperMetadata.class);
    }

    public CitationNeighborhood citationNeighborhood(CitationNeighborhood.Seed seed) {
        return citationClient.post().uri("/api/v1/papers/citation-graph")
                .body(seed).retrieve().body(CitationNeighborhood.class);
    }

    private String normalizeProvider(String provider) {
        if (provider == null || provider.isBlank()) {
            return "openalex";
        }
        String p = provider.trim().toLowerCase();
        if ("semantic-scholar".equals(p) || "s2".equals(p)) {
            return "semanticscholar";
        }
        return p;
    }
}
