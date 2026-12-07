package com.seapp.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

import com.seapp.client.ClarificationClient;
import com.seapp.entity.LiteratureSearch;
import com.seapp.entity.LiteratureSearchResult;
import com.seapp.entity.Paper;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.RelevanceStatus;
import com.seapp.enums.SearchStatus;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.LiteratureSearchRepository;
import com.seapp.repository.LiteratureSearchResultRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClientException;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest(properties = "M4_CODE_MODE_ENABLED=true")
@Transactional
class BenchmarkComparisonServiceTest {
    @Autowired BenchmarkComparisonService service;
    @Autowired UserRepository users;
    @Autowired ResearchProjectRepository projects;
    @Autowired LiteratureSearchRepository searches;
    @Autowired LiteratureSearchResultRepository searchResults;
    @Autowired PaperRepository papers;
    @Autowired ProjectPaperRepository links;
    @Autowired ObjectMapper json;
    @MockitoBean ClarificationClient ai;

    @Test
    void comparesOnlySelectedPapersUsingTheSelectedSearchAndReturnsGroundedScores() {
        var owner = users.save(User.builder().email(UUID.randomUUID() + "@example.test").password("test").displayName("Test").build());
        var project = projects.save(ResearchProject.builder().user(owner).title("Fixture").originalIdea("Benchmark scores").build());
        var search = searches.save(LiteratureSearch.builder().project(project).queryText("Cityscapes")
                .benchmarkName("Cityscapes").status(SearchStatus.COMPLETED).build());
        var atlas = papers.save(Paper.builder().title("Atlas").authors("[]").doi("10.5555/atlas").build());
        var cedar = papers.save(Paper.builder().title("Cedar").authors("[]").doi("10.5555/cedar").build());
        var beacon = papers.save(Paper.builder().title("Beacon").authors("[]").doi("10.5555/beacon").build());
        for (var paper : List.of(atlas, cedar, beacon)) {
            links.save(ProjectPaper.builder().project(project).paper(paper)
                    .relevanceStatus(paper == beacon ? RelevanceStatus.UNREVIEWED : RelevanceStatus.SELECTED).build());
        }
        searchResults.saveAndFlush(LiteratureSearchResult.builder().search(search).paper(atlas)
                .id(new LiteratureSearchResult.LiteratureSearchResultId(search.getId(), atlas.getId()))
                .rawResult("{\"m3DocumentUrl\":\"https://example.org/atlas.pdf\"}").build());

        var selection = new BenchmarkComparisonService.Selection(search.getId(), "Cityscapes");
        assertThatThrownBy(() -> service.compare(UUID.randomUUID(), project.getId(), selection))
                .isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> service.compare(owner.getId(), project.getId(),
                new BenchmarkComparisonService.Selection(search.getId(), "GSM8K")))
                .isInstanceOf(ResourceNotFoundException.class);
        verifyNoInteractions(ai);

        when(ai.compareCodeMode(any())).thenReturn(json.readTree("""
                {"report":{"analysis":"Cedar scored 83.7%% [E1].","table":"| Code Mode |",
                "sources":{"E1":{"paper":"%s","quote":"Cedar (Ours) | 83.7","source_url":"https://example.org/cedar"}}}}
                """.formatted(cedar.getId())));
        var result = service.compare(owner.getId(), project.getId(), selection);
        assertThat(result.analysis()).contains("83.7%");
        assertThat(result.table()).contains("Code Mode");
        assertThat(result.sources()).singleElement().satisfies(source -> {
            assertThat(source.title()).isEqualTo("Cedar");
            assertThat(source.quote()).isEqualTo("Cedar (Ours) | 83.7");
        });
        verify(ai).compareCodeMode(argThat(body -> body.path("papers").size() == 2
                && body.path("papers").toString().contains("https://example.org/atlas.pdf")
                && !body.path("papers").toString().contains(beacon.getId().toString())));
        when(ai.compareCodeMode(any())).thenThrow(new RestClientException("Reader unavailable"));
        assertThat(service.compare(owner.getId(), project.getId(), selection)).isNull();
    }
}
