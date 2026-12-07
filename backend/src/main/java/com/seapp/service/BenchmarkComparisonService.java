package com.seapp.service;

import com.fasterxml.jackson.annotation.JsonProperty;
import com.seapp.client.ClarificationClient;
import com.seapp.dto.paper.ReportEvidenceReference;
import com.seapp.entity.LiteratureSearch;
import com.seapp.enums.RelevanceStatus;
import com.seapp.enums.SearchPurpose;
import com.seapp.enums.SearchStatus;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.LiteratureSearchRepository;
import com.seapp.repository.LiteratureSearchResultRepository;
import com.seapp.repository.ProjectPaperRepository;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;
import java.net.URI;
import java.util.*;
import java.util.stream.Collectors;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
public class BenchmarkComparisonService {
    private static final int MAX_COMPARE_PAPERS = 20;
    private final ProjectAccessService access;
    private final LiteratureSearchRepository searches;
    private final LiteratureSearchResultRepository searchResults;
    private final ProjectPaperRepository selections;
    private final ClarificationClient ai;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    @Value("${M4_CODE_MODE_ENABLED:false}")
    private boolean enabled;

    public record Selection(@NotNull UUID searchId, @NotBlank @Size(max = 250) String benchmark) { }
    public record Result(String analysis, String table, List<ReportEvidenceReference> sources) { }
    private record ComparisonPaper(String id, String title, String doi, @JsonProperty("source_url") String sourceUrl) { }

    public Result compare(UUID userId, UUID projectId, Selection selection) {
        var papers = tx.execute(status -> {
            access.requireOwned(userId, projectId);
            var search = searches.findByIdAndProjectIdAndStatus(selection.searchId(), projectId, SearchStatus.COMPLETED)
                    .orElseThrow(() -> new ResourceNotFoundException("Completed literature search not found."));
            if (!hasBenchmark(search, selection.benchmark())) {
                throw new ResourceNotFoundException("Benchmark not found in the selected search.");
            }
            return enabled ? selectedPapers(projectId, search.getId()) : List.<ComparisonPaper>of();
        });
        if (papers == null || papers.size() < 2) return null;
        try {
            var response = ai.compareCodeMode(json.valueToTree(Map.of(
                    "question", "Compare methods", "benchmark", selection.benchmark(), "papers", papers)));
            if (response == null) return null;
            var report = response.path("report");
            var analysis = report.path("analysis").asText("");
            var table = report.path("table").asText("");
            if (analysis.isBlank() || table.isBlank() || !report.path("sources").isObject()) return null;
            var titles = papers.stream().collect(Collectors.toMap(ComparisonPaper::id, ComparisonPaper::title));
            var sources = new ArrayList<ReportEvidenceReference>();
            for (var field : report.path("sources").properties()) {
                var source = field.getValue();
                var title = titles.get(source.path("paper").asText());
                var quote = source.path("quote").asText("");
                var url = sourceUrl(source.path("source_url").asText(""));
                if (!field.getKey().matches("E[1-9][0-9]*") || title == null || quote.isBlank() || url == null) return null;
                sources.add(new ReportEvidenceReference(field.getKey(), title, null, quote, url,
                        source.path("protocol_quote").asText(null)));
            }
            return sources.isEmpty() ? null : new Result(analysis, table, sources);
        } catch (RestClientException | tools.jackson.core.JacksonException error) {
            return null;
        }
    }

    private static boolean hasBenchmark(LiteratureSearch search, String name) {
        return name.equals(search.getBenchmarkName())
                || (search.isBenchmarkSearch() && search.getSearchPurpose() == SearchPurpose.EVIDENCE_SEARCH
                    && name.equals(search.getQueryText()))
                || (search.getBenchmarkBaselines() != null
                    && search.getBenchmarkBaselines().stream().anyMatch(entry -> name.equals(entry.benchmark())))
                || (search.getBenchmarkSota() != null
                    && search.getBenchmarkSota().stream().anyMatch(entry -> name.equals(entry.benchmark())));
    }

    private List<ComparisonPaper> selectedPapers(UUID projectId, UUID searchId) {
        var papers = selections.findAllByProject(projectId).stream()
                .filter(link -> link.getRelevanceStatus() == RelevanceStatus.SELECTED)
                .map(link -> link.getPaper()).toList();
        if (papers.size() < 2) return List.of();
        var selected = papers.stream().map(paper -> paper.getId()).collect(Collectors.toSet());
        var documentUrls = new HashMap<UUID, String>();
        for (var row : searchResults.findBySearch_IdAndPaper_IdIn(searchId, selected)) {
            if (row.getRawResult() == null) continue;
            try {
                var metadata = json.readTree(row.getRawResult());
                if (metadata.isTextual()) metadata = json.readTree(metadata.asText());
                var url = sourceUrl(metadata.path("m3DocumentUrl").asText(""));
                if (url != null) documentUrls.put(row.getPaper().getId(), url);
            } catch (tools.jackson.core.JacksonException malformedLegacyResult) {
                // The paper's original source remains available.
            }
        }
        return papers.stream().filter(paper -> paper.getDoi() != null || paper.getSourceUrl() != null
                        || documentUrls.containsKey(paper.getId()))
                .sorted(Comparator.comparing(paper -> paper.getId())).limit(MAX_COMPARE_PAPERS)
                .map(paper -> new ComparisonPaper(paper.getId().toString(), paper.getTitle(), paper.getDoi(),
                        documentUrls.getOrDefault(paper.getId(), paper.getSourceUrl()))).toList();
    }

    private static String sourceUrl(String url) {
        try {
            var uri = URI.create(url);
            var scheme = uri.getScheme();
            if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) return null;
            if (uri.getHost() == null || uri.getUserInfo() != null) return null;
            return uri.toASCIIString().replace("(", "%28").replace(")", "%29");
        } catch (IllegalArgumentException error) {
            return null;
        }
    }
}
