package com.seapp.client;

import com.seapp.dto.PaperMetadata;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.time.Duration;
import java.util.List;
import java.time.LocalDate;

/**
 * Calls the Python AI service for scholarly source integration
 * (OpenAlex / Semantic Scholar). The AI service owns fetch + normalize;
 * this backend owns persistence, auth and orchestration.
 */
@Component
public class AiScholarClient {

    private final RestClient restClient;

    public AiScholarClient(@Value("${seapp.ai.base-url:http://localhost:8000}") String baseUrl,
                           @Value("${seapp.ai.timeout-seconds:120}") int timeoutSeconds) {
        SimpleClientHttpRequestFactory factory = new SimpleClientHttpRequestFactory();
        factory.setConnectTimeout(Duration.ofSeconds(5));
        factory.setReadTimeout(Duration.ofSeconds(Math.max(1, timeoutSeconds)));
        this.restClient = RestClient.builder()
                .baseUrl(baseUrl)
                .requestFactory(factory)
                .build();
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
