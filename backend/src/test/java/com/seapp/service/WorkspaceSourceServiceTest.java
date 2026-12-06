package com.seapp.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;

import com.seapp.client.ClarificationClient;
import com.seapp.dto.PaperMetadata;
import com.seapp.dto.SourceToolRequest;
import com.seapp.entity.Paper;
import com.seapp.entity.ProjectPaper;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperRepository;

import tools.jackson.databind.ObjectMapper;

class WorkspaceSourceServiceTest {
    private final ProjectAccessService access = mock(ProjectAccessService.class);
    private final ProjectPaperRepository links = mock(ProjectPaperRepository.class);
    private final PaperService papers = mock(PaperService.class);
    private final ClarificationClient client = mock(ClarificationClient.class);
    private final TransactionTemplate tx = mock(TransactionTemplate.class);
    private final UUID user = UUID.randomUUID(), project = UUID.randomUUID(), paperId = UUID.randomUUID();
    private WorkspaceSourceService service;
    private final PaperMetadata metadata = new PaperMetadata("openalex", "W2", "Source title", List.of("Author"),
            2025, "Venue", "10.1234/result", "https://example.org/paper", "Abstract", 5, null);

    @BeforeEach void setup() {
        when(tx.execute(any())).thenAnswer(i -> ((TransactionCallback<?>) i.getArgument(0)).doInTransaction(mock(TransactionStatus.class)));
        service = new WorkspaceSourceService(access, links, papers, client, tx, new ObjectMapper());
    }

    private void seed(String provider, String externalId, String doi) {
        when(links.findByProjectIdAndPaperId(project, paperId)).thenReturn(Optional.of(ProjectPaper.builder()
                .paper(Paper.builder().id(paperId).title("Seed").sourceProvider(provider).externalId(externalId).doi(doi).build()).build()));
    }

    @Test void ownershipFailureStopsBeforeAnySourceOrPaperAccess() {
        when(access.requireOwned(user, project)).thenThrow(new ResourceNotFoundException("missing"));
        assertThatThrownBy(() -> service.fetch(user, project,
                new SourceToolRequest("get_paper_details", paperId, null, null, null, null, null)))
                .isInstanceOf(ResourceNotFoundException.class);
        verifyNoInteractions(client, links, papers);
    }

    @Test void cannotUseAPaperOutsideTheOwnedProject() {
        when(links.findByProjectIdAndPaperId(project, paperId)).thenReturn(Optional.empty());
        assertThatThrownBy(() -> service.fetch(user, project,
                new SourceToolRequest("explore_citations", paperId, null, "citations", null, null, 5)))
                .isInstanceOf(ResourceNotFoundException.class);
        verifyNoInteractions(client, papers);
    }

    @Test void doiDetailsReturnFreshSourceMetadataWithoutSavingOrSelecting() {
        when(client.sources(eq(project), any())).thenReturn(List.of(metadata));
        var result = service.fetch(user, project,
                new SourceToolRequest("get_paper_details", null, "10.1234/result", null, null, null, null));
        assertThat(result).hasSize(1);
        assertThat(result.getFirst().metadata()).isEqualTo(metadata);
        verify(client).sources(eq(project), argThat(body -> body.path("external_id").asText().equals("10.1234/result")));
        verifyNoInteractions(papers, links);
    }

    @Test void recommendationMapsProjectSeedsToDoiAndDedupesReturnedPapers() {
        seed("openalex", "W1", "10.1234/seed");
        when(client.sources(eq(project), any())).thenReturn(List.of(metadata, metadata));
        when(papers.upsertFromMetadata(metadata)).thenReturn(Paper.builder().id(UUID.randomUUID()).build());
        var result = service.fetch(user, project,
                new SourceToolRequest("recommend_papers", null, null, null, List.of(paperId), List.of(), 5));
        assertThat(result).hasSize(1);
        verify(client).sources(eq(project), argThat(body -> body.path("provider").asText().equals("semanticscholar") &&
                body.path("positive_ids").get(0).asText().equals("DOI:10.1234/seed")));
        verify(papers, never()).updateProjectPaper(any(), any(), any(), any());
        verify(papers, never()).linkPaper(any(), any(), any());
    }

    @Test void citationTraversalUsesServerOwnedProviderAndPreservesDirection() {
        seed("openalex", "W1", null);
        when(client.sources(eq(project), any())).thenReturn(List.of());
        service.fetch(user, project, new SourceToolRequest("explore_citations", paperId, null, "references", null, null, 3));
        verify(client).sources(eq(project), argThat(body -> body.path("external_id").asText().equals("W1") &&
                body.path("relation").asText().equals("references") && body.path("limit").asInt() == 3));
    }

    @Test void unusableRecommendationSeedFailsBeforeNetwork() {
        seed("openalex", "W1", null);
        assertThatThrownBy(() -> service.fetch(user, project,
                new SourceToolRequest("recommend_papers", null, null, null, List.of(paperId), List.of(), 5)))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("DOI");
        verifyNoInteractions(client, papers);
    }

    @Test void conflictingSeedsFailBeforeNetwork() {
        assertThatThrownBy(() -> service.fetch(user, project,
                new SourceToolRequest("recommend_papers", null, null, null, List.of(paperId), List.of(paperId), 5)))
                .isInstanceOf(IllegalArgumentException.class);
        verifyNoInteractions(client, papers, links);
    }

    @Test void sourceFailureDoesNotSaveResultsOrLeakProviderDetails() {
        when(client.sources(eq(project), any())).thenThrow(new RestClientException("private provider response"));
        assertThatThrownBy(() -> service.fetch(user, project,
                new SourceToolRequest("get_paper_details", null, "10.1234/test", null, null, null, null)))
                .isInstanceOf(AiServiceException.class).hasMessageNotContaining("private");
        verifyNoInteractions(papers);
    }
}
