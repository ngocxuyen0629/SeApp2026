package com.seapp.service;

import java.util.Optional;
import java.util.UUID;
import java.util.regex.Pattern;

import com.seapp.client.AiScholarClient;
import com.seapp.dto.paper.CitationNeighborhood;
import com.seapp.entity.Paper;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.LiteratureSearchResultRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProjectPaperRepository;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
public class PaperCitationService {
    private static final Pattern OPENALEX_ID = Pattern.compile("W[0-9]{1,22}");

    private final ProjectAccessService access;
    private final ProjectPaperRepository projectPapers;
    private final LiteratureSearchResultRepository searchResults;
    private final PaperRepository papers;
    private final TransactionTemplate tx;
    private final AiScholarClient scholar;
    private final ObjectMapper json;

    public CitationNeighborhood get(UUID userId, UUID projectId, UUID paperId, String expand, boolean similarity) {
        if (similarity && expand != null) {
            throw new IllegalArgumentException("Similarity is available for the selected project paper only.");
        }
        if (expand != null && !OPENALEX_ID.matcher(expand).matches()) {
            throw new IllegalArgumentException("Invalid OpenAlex paper ID.");
        }
        var seed = tx.execute(status -> {
            access.requireOwned(userId, projectId);
            var paper = projectPapers.findByProjectIdAndPaperId(projectId, paperId).map(link -> link.getPaper())
                    .or(() -> searchResults.existsBySearch_Project_IdAndPaper_Id(projectId, paperId)
                            ? papers.findById(paperId) : Optional.empty())
                    .orElseThrow(() -> new ResourceNotFoundException("Paper not found in this project."));
            if (expand != null) return new CitationNeighborhood.Seed(expand, null, null, null, false, false);
            String externalId = paper.getExternalId();
            String openalexId = "openalex".equals(paper.getSourceProvider()) && externalId != null
                    && OPENALEX_ID.matcher(externalId).matches() ? externalId : null;
            String url = paper.getSourceUrl();
            return new CitationNeighborhood.Seed(openalexId, paper.getDoi(),
                    url != null && url.length() <= 2048 ? url : null,
                    openalexId == null ? null : publicationPeriod(paper), true, similarity);
        });
        try {
            var result = scholar.citationNeighborhood(seed);
            if (result != null) return result;
            throw new AiServiceException("OpenAlex returned no citation data. Try again.", null);
        } catch (RestClientResponseException ex) {
            if (ex.getStatusCode().value() == 404) {
                throw new ResourceNotFoundException("Could not identify this paper in OpenAlex. A DOI or indexed arXiv ID is needed.");
            }
            throw new AiServiceException(similarity ? "Could not load similar papers from OpenAlex. Try again."
                    : "Could not load citations from OpenAlex. Try again.", ex);
        } catch (RestClientException ex) {
            throw new AiServiceException(similarity ? "Could not load similar papers from OpenAlex. Try again."
                    : "Could not load citations from OpenAlex. Try again.", ex);
        }
    }

    private String publicationPeriod(Paper paper) {
        if (paper.getMetadata() == null || paper.getMetadata().isBlank()) return null;
        try {
            var metadata = json.readTree(paper.getMetadata());
            var precision = metadata.path("publication_date_precision").asString("");
            if ("year".equals(precision) && paper.getPublicationYear() != null) {
                return paper.getPublicationYear().toString();
            }
            var date = metadata.path("publication_date").asString("");
            if (("day".equals(precision) || "month".equals(precision))
                    && date.matches("[0-9]{4}-(0[1-9]|1[0-2])(-[0-9]{2})?")) {
                return date.substring(0, 7);
            }
        } catch (JacksonException ignored) {
            // Old metadata may lack a usable date; resolve it from OpenAlex on demand.
        }
        return null;
    }
}
