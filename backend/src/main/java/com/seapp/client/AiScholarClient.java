package com.seapp.client;

import com.seapp.dto.PaperMetadata;
import com.seapp.dto.SearchExecution;
import com.seapp.dto.paper.BenchmarkSuggestionDto.Candidate;
import com.seapp.dto.paper.CitationNeighborhood;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.core.ParameterizedTypeReference;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.util.List;
import java.time.LocalDate;
import java.util.LinkedHashMap;
import java.util.Map;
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
    private final RestClient profileSuggestionsClient;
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
        this.profileSuggestionsClient = benchmarkClient.mutate().requestFactory(requestFactory(95)).build();
        this.citationClient = benchmarkClient.mutate().requestFactory(requestFactory(25)).build();
    }

    private static SimpleClientHttpRequestFactory requestFactory(int readTimeoutSeconds) {
        var factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(readTimeoutSeconds));
        return factory;
    }

    public List<Candidate> profileBenchmarkSuggestions(Map<?, ?> fields, String searchQuery, Consumer<String> progress) {
        var body = new LinkedHashMap<String, Object>();
        body.put("fields", fields);
        if (searchQuery != null) body.put("search_query", searchQuery);
        if (progress != null) {
            return List.of(AiWorkflowStream.post(profileSuggestionsClient,
                    "/api/v1/papers/profile-benchmark-suggestions/stream", body, Candidate[].class, progress));
        }
        return profileSuggestionsClient.post()
                .uri("/api/v1/papers/profile-benchmark-suggestions")
                .body(body)
                .retrieve().body(new ParameterizedTypeReference<List<Candidate>>() {});
    }

    public SearchExecution searchProfile(List<String> queries, boolean titleLookup, boolean independent,
                                         LocalDate cutoff, int limit, Consumer<String> progress) {
        var body = new LinkedHashMap<String, Object>(Map.of(
                "query", queries.getFirst(), "queries", queries, "title_lookup", titleLookup,
                "independent", independent, "limit", limit));
        if (cutoff != null) body.put("cutoff", cutoff.toString());
        if (progress != null) {
            return AiWorkflowStream.post(benchmarkClient, "/api/v1/papers/profile-search/stream?include_attempts=true",
                    body, SearchExecution.class, progress);
        }
        return benchmarkClient.post().uri("/api/v1/papers/profile-search?include_attempts=true")
                .body(body).retrieve().body(SearchExecution.class);
    }

    public SearchExecution search(String provider, String query, int perPage, int page) {
        return search(provider, query, perPage, page, null, false, false, null);
    }

    public SearchExecution search(String provider, String query, int perPage, int page,
                                     LocalDate fromPublicationDate, boolean newest) {
        return search(provider, query, perPage, page, fromPublicationDate, newest, false, null);
    }

    public SearchExecution search(String provider, String query, int perPage, int page,
                                     LocalDate fromPublicationDate, boolean newest, boolean mostCited, Integer minCitations) {
        return restClient.get()
                .uri(b -> {
                    b.path("/api/v1/papers/search")
                        .queryParam("q", "{query}")
                        .queryParam("include_attempts", true)
                        .queryParam("provider", normalizeProvider(provider))
                        .queryParam("per_page", perPage > 0 ? perPage : 100)
                        .queryParam("page", page > 0 ? page : 1);
                    if (fromPublicationDate != null) b.queryParam("from_publication_date", fromPublicationDate);
                    if (newest) b.queryParam("newest", true);
                    if (mostCited) b.queryParam("most_cited", true);
                    if (minCitations != null) b.queryParam("min_citations", minCitations);
                    return b.build(query);
                })
                .retrieve()
                .body(SearchExecution.class);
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

    public byte[] citationPdf(String digest) {
        return citationClient.get().uri("/api/v1/papers/citation-pdfs/{digest}/file", digest)
                .retrieve().body(byte[].class);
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
