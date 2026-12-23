package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.isNull;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.client.AiScholarClient;
import com.seapp.dto.LiteratureSearchRequest;
import com.seapp.dto.LiteratureSearchResponse;
import com.seapp.dto.LiteratureSearchSummary;
import com.seapp.dto.PaperMetadata;
import com.seapp.dto.QueryAttempt;
import com.seapp.dto.SearchExecution;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.ProblemProfile;
import com.seapp.entity.User;
import com.seapp.enums.ClarificationStatus;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.SearchStatus;
import com.seapp.enums.UserRole;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.LiteratureSearchRepository;
import com.seapp.repository.LiteratureSearchResultRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProblemProfileRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

/**
 * Integration test cho LiteratureSearchService (dùng H2, AI service được mock).
 * Trọng tâm: luồng tìm kiếm tài liệu và việc kiểm tra quyền sở hữu dự án.
 */
@SpringBootTest
@Transactional
class LiteratureSearchServiceTest {

    @MockitoBean
    private AiScholarClient aiScholarClient;

    @Autowired
    private LiteratureSearchService literatureSearchService;

    @Autowired
    private LiteratureSearchRepository searchRepository;

    @Autowired
    private LiteratureSearchResultRepository resultRepository;

    @Autowired
    private PaperRepository paperRepository;

    @Autowired
    private PaperService paperService;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ProblemProfileRepository profiles;

    @Autowired
    private jakarta.persistence.EntityManager entityManager;

    private User owner;
    private User stranger;
    private ResearchProject project;

    @BeforeEach
    void setUp() {
        owner = userRepository.save(User.builder()
                .email("owner-" + UUID.randomUUID() + "@seapp.dev")
                .password("secret-hash")
                .displayName("Owner")
                .role(UserRole.USER)
                .build());
        stranger = userRepository.save(User.builder()
                .email("stranger-" + UUID.randomUUID() + "@seapp.dev")
                .password("secret-hash")
                .displayName("Stranger")
                .role(UserRole.USER)
                .build());
        project = projectRepository.save(ResearchProject.builder()
                .user(owner)
                .title("Dự án kiểm thử")
                .originalIdea("Kiểm thử tìm kiếm tài liệu")
                .build());
    }

    private static SearchExecution execution(PaperMetadata... papers) {
        return new SearchExecution(List.of(papers), List.of(), false);
    }

    private void mockProviderReturnsTwoPapers() {
        when(aiScholarClient.search(anyString(), anyString(), anyInt(), anyInt())).thenReturn(execution(
                new PaperMetadata("openalex", "W1", "Paper thứ nhất", List.of("A"), 2023, "ICML",
                        "10.1000/one", "https://example.org/1", "Tóm tắt 1", 5, "{\"cited_by_count\":5}"),
                new PaperMetadata("openalex", "W2", "Paper thứ hai", List.of("B"), 2024, "NeurIPS",
                        "10.1000/two", "https://example.org/2", "Tóm tắt 2", 9, "{\"cited_by_count\":9}")));
    }

    private ProblemProfile confirmedProfile(String query, String constraint) {
        return profiles.saveAndFlush(ProblemProfile.builder().project(project).version(1)
                .clarificationStatus(ClarificationStatus.CLARIFIED)
                .profileData(Map.of("keywords", query, "fields", Map.of("constraints", List.of(
                        Map.of("value", constraint, "status", "CONFIRMED", "deferred", false),
                        Map.of("value", "Papers published from 2024 onward", "status", "CONFIRMED", "deferred", true)))))
                .build());
    }

    @Test
    void automaticSearchUsesConfirmedQueryAndReusesResultsOnRetry() {
        project.setCurrentStage(JourneyStage.LITERATURE_DISCOVERY);
        projectRepository.saveAndFlush(project);
        String query = "(sleep OR rest) AND memory";
        var confirmed = profiles.saveAndFlush(ProblemProfile.builder().project(project).version(1)
                .clarificationStatus(ClarificationStatus.CLARIFIED).profileData(java.util.Map.of("keywords", query)).build());
        assertThatThrownBy(() -> literatureSearchService.searchAfterClarification(owner.getId(), project.getId()))
                .isInstanceOf(com.seapp.exception.ApiException.class);
        project.setAutomaticLiteratureProfileId(confirmed.getId());
        projectRepository.saveAndFlush(project);
        mockProviderReturnsTwoPapers();

        var first = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());
        var replay = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());

        assertThat(first.query()).isEqualTo(query);
        assertThat(replay.id()).isEqualTo(first.id());
        assertThat(replay.results()).hasSize(2);
        verify(aiScholarClient).search("semanticscholar", query, 20, 1);
        assertThat(searchRepository.findByProjectIdOrderByCreatedAtDesc(project.getId())).hasSize(1);
    }

    @Test
    void automaticSearchUsesConfirmedPublicationYearAndPersistsOnlyInScopeResults() {
        project.setCurrentStage(JourneyStage.LITERATURE_DISCOVERY);
        String query = "(sleep OR rest) AND memory";
        var confirmed = confirmedProfile(query,
                "Nghiên cứu bằng tiếng Anh, đã qua bình duyệt, có tóm tắt truy cập công khai và được xuất bản từ năm 2019 trở đi");
        project.setAutomaticLiteratureProfileId(confirmed.getId());
        projectRepository.saveAndFlush(project);
        var cutoff = LocalDate.of(2019, 1, 1);
        when(aiScholarClient.searchProfile(eq(List.of(query)), eq(false), eq(false), eq(cutoff), eq(20), isNull())).thenReturn(execution(
                new PaperMetadata("openalex", "W1", "Older", List.of(), 2018, null, null, null, null, 1, null),
                new PaperMetadata("openalex", "W2", "In scope", List.of(), 2019, null, null, null, null, 2, null),
                new PaperMetadata("openalex", "W3", "Unknown year", List.of(), null, null, null, null, null, 3, null)));

        var result = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());
        var replay = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());

        verify(aiScholarClient).searchProfile(eq(List.of(query)), eq(false), eq(false), eq(cutoff), eq(20), isNull());
        assertThat(replay.id()).isEqualTo(result.id());
        assertThat(replay.results()).singleElement().satisfies(item -> {
            assertThat(item.paper().title()).isEqualTo("In scope");
            assertThat(item.paper().publicationYear()).isEqualTo(2019);
            assertThat(item.rankPosition()).isEqualTo(1);
        });
        assertThat(paperService.list(owner.getId(), project.getId())).singleElement()
                .satisfies(item -> assertThat(item.paper().title()).isEqualTo("In scope"));
    }

    @Test
    void profileQueriesArePassedVerbatimAndAttemptsSurviveReload() {
        var queries = List.of("C++ retrieval, a;b & tiếng Việt", "probabilistic decisions in RAG");
        var attempts = List.of(
                new QueryAttempt(0, "semanticscholar", queries.getFirst(), "empty", Map.of()),
                new QueryAttempt(1, "openalex", queries.getLast(), "empty", Map.of()));
        var profile = profiles.saveAndFlush(ProblemProfile.builder().project(project).version(1)
                .clarificationStatus(ClarificationStatus.CLARIFIED)
                .profileData(Map.of("fields", Map.of(), "keywords", queries.getFirst(),
                        "search_keywords", Map.of("queries", queries))).build());
        project.setAutomaticLiteratureProfileId(profile.getId());
        projectRepository.saveAndFlush(project);
        when(aiScholarClient.searchProfile(queries, false, false, null, 20, null))
                .thenReturn(new SearchExecution(List.of(), attempts, false));

        var automatic = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());
        var byProfile = literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest(null, null, 20, 1, "semanticscholar"));
        entityManager.flush();
        entityManager.clear();

        assertThat(automatic.query()).isEqualTo("Q1 \"C++ retrieval, a;b & tiếng Việt\"\nQ2 \"probabilistic decisions in RAG\"");
        assertThat(byProfile.queryAttempts()).isEqualTo(attempts);
        assertThat(literatureSearchService.getById(owner.getId(), automatic.id()).queryAttempts()).isEqualTo(attempts);
        assertThat(literatureSearchService.listByProject(owner.getId(), project.getId()))
                .allSatisfy(row -> assertThat(row.queryAttempts()).isEqualTo(attempts));
    }

    @Test
    void explicitNumberedQueriesUseTheSameProfileSearchWorkflow() {
        var queries = List.of("urban street segmentation", "road scene parsing");
        var attempts = List.of(new QueryAttempt(0, "semanticscholar", queries.getFirst(), "empty", Map.of()),
                new QueryAttempt(1, "semanticscholar", queries.getLast(), "empty", Map.of()));
        when(aiScholarClient.searchProfile(queries, false, false, null, 20, null))
                .thenReturn(new SearchExecution(List.of(), attempts, false));

        var input = "Q1 \"urban street segmentation\" Q2 \"road scene parsing\"";
        var result = literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest(input, null, 20, 1, "openalex"));
        assertThat(result.query()).isEqualTo("Q1 \"urban street segmentation\"\nQ2 \"road scene parsing\"");
        assertThat(result.queryAttempts()).isEqualTo(attempts);
        verify(aiScholarClient).searchProfile(queries, false, false, null, 20, null);
    }

    @Test
    void selectedBenchmarkSearchPersistsMetadataWithoutIncludingPapers() {
        var query = "\"GSM8K\"~14~\"evaluate\" cites:W1";
        var paper = new PaperMetadata("openalex", "W2", "Evaluated paper", List.of(),
                2026, null, null, null, null, 1, null);
        when(aiScholarClient.search("openalex", query, 5, 1)).thenReturn(execution(paper));
        var request = new LiteratureSearchRequest(query, null, 5, 1, "openalex", null, false, false, null, "GSM8K");
        var search = literatureSearchService.search(owner.getId(), project.getId(), request);
        entityManager.flush();
        entityManager.clear();
        var reloaded = literatureSearchService.getById(owner.getId(), search.id(), LiteratureSearchService.View.RANKED);

        assertThat(reloaded.status()).isEqualTo(SearchStatus.COMPLETED);
        assertThat(reloaded.results()).singleElement().satisfies(item -> {
            assertThat(item.paper().title()).isEqualTo("Evaluated paper");
            assertThat(item.pdfEvidence()).isNull();
        });
        assertThat(paperService.list(owner.getId(), project.getId())).isEmpty();
        assertThat(literatureSearchService.listByProject(owner.getId(), project.getId()).getFirst().benchmarks())
                .containsExactly("GSM8K");
        assertThatThrownBy(() -> literatureSearchService.getById(stranger.getId(), search.id()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void explicitSearchCombinesConfirmedAndRequestedCutoffsWithoutChangingQueryOrRanking() {
        confirmedProfile("profile query", "Include only papers published from 2019 onward; "
                + "exclude papers published after 2020; datasets from 2024 are preferred.");
        var profileCutoff = LocalDate.of(2019, 1, 1);
        var laterCutoff = LocalDate.of(2021, 6, 1);
        when(aiScholarClient.search("openalex", "explicit query", 5, 2, profileCutoff, false, true, 20))
                .thenReturn(execution());
        when(aiScholarClient.search("openalex", "explicit query", 5, 2, laterCutoff, true, false, null))
                .thenReturn(execution());

        literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest("explicit query", null, 5, 2, "openalex", LocalDate.of(2018, 1, 1), false, true, 20));
        literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest("explicit query", null, 5, 2, "openalex", laterCutoff, true, false, null));

        verify(aiScholarClient).search("openalex", "explicit query", 5, 2, profileCutoff, false, true, 20);
        verify(aiScholarClient).search("openalex", "explicit query", 5, 2, laterCutoff, true, false, null);
    }

    @Test
    void vagueAndNonPublicationDatesDoNotCreateACutoff() {
        confirmedProfile("profile query", "Ưu tiên nghiên cứu mới; dữ liệu thu thập từ năm 2019 trở đi.");

        when(aiScholarClient.search("openalex", "my query", 5, 1)).thenReturn(execution());
        literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest("my query", null, 5, 1, "openalex"));

        verify(aiScholarClient).search("openalex", "my query", 5, 1);
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "Exclude papers published after 2020",
            "Do not include papers published after 2020",
            "Papers must not be published after 2020",
            "Papers published after 2020 are excluded",
            "Không lấy các bài báo xuất bản sau năm 2020",
            "Loại trừ các bài báo xuất bản sau năm 2020"
    })
    void excludedPublicationDatesDoNotCreateALowerCutoff(String constraint) {
        confirmedProfile("profile query", constraint);

        when(aiScholarClient.search("openalex", "my query", 5, 1)).thenReturn(execution());
        literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest("my query", null, 5, 1, "openalex"));

        verify(aiScholarClient).search("openalex", "my query", 5, 1);
    }

    @Test
    void keepsProviderRankAndCitationCountsEvenWithOlderPaperMetadata() {
        paperRepository.save(com.seapp.entity.Paper.builder().title("Existing paper").doi("10.1000/one")
                .authors("[]").citationCount(1).build());
        var cutoff = java.time.LocalDate.of(2023, 11, 23);
        when(aiScholarClient.search("openalex", "sleep", 5, 1, cutoff, false, true, 20)).thenReturn(execution(
                new PaperMetadata("openalex", "W1", "Existing paper", List.of(), 2025, "Journal",
                        "10.1000/one", null, null, 80, null),
                new PaperMetadata("openalex", "W2", "New paper", List.of(), 2024, "Journal",
                        "10.1000/two", null, null, 20, null)));

        var request = new LiteratureSearchRequest("sleep", null, 5, 1, "openalex", cutoff, false, true, 20);
        var search = literatureSearchService.search(owner.getId(), project.getId(), request);
        var reloaded = literatureSearchService.getById(owner.getId(), search.id());

        assertThat(reloaded.results()).extracting(com.seapp.dto.SearchResultItem::citationCount).containsExactly(80, 20);
        assertThat(reloaded.results()).extracting(com.seapp.dto.SearchResultItem::rankPosition).containsExactly(1, 2);
        assertThat(reloaded.results().getFirst().paper().citationCount()).isEqualTo(1);
    }

    @Test
    @DisplayName("search: tạo lượt tìm, lưu kết quả và trả về danh sách bài báo")
    void search_persistsResults() {
        mockProviderReturnsTwoPapers();
        LiteratureSearchRequest request = new LiteratureSearchRequest("transformer", null, 25, 1, "openalex");

        LiteratureSearchResponse response = literatureSearchService.search(owner.getId(), project.getId(), request);

        assertThat(response.status()).isEqualTo(SearchStatus.COMPLETED);
        assertThat(response.resultCount()).isEqualTo(2);
        assertThat(response.results()).hasSize(2);
        assertThat(response.results().get(0).paper().title()).isEqualTo("Paper thứ nhất");
        assertThat(response.results().get(0).paper().citationCount()).isEqualTo(5);
        assertThat(response.results().get(1).rankPosition()).isEqualTo(2);

        assertThat(searchRepository.findByProjectIdOrderByCreatedAtDesc(project.getId())).hasSize(1);
        assertThat(resultRepository.findAll()).hasSize(2);
        assertThat(paperRepository.findAll()).hasSize(2);
    }

    @Test
    @DisplayName("search: chạy lại với cùng DOI thì không tạo bản ghi papers trùng")
    void search_reusesExistingPaper() {
        mockProviderReturnsTwoPapers();
        LiteratureSearchRequest request = new LiteratureSearchRequest("transformer", null, 25, 1, "openalex");

        literatureSearchService.search(owner.getId(), project.getId(), request);
        literatureSearchService.search(owner.getId(), project.getId(), request);

        assertThat(paperRepository.findAll()).hasSize(2);
        assertThat(resultRepository.findAll()).hasSize(4);
    }

    @Test
    @DisplayName("search: người không sở hữu dự án bị chặn")
    void search_rejectsForeignProject() {
        mockProviderReturnsTwoPapers();
        LiteratureSearchRequest request = new LiteratureSearchRequest("transformer", null, 25, 1, "openalex");

        assertThatThrownBy(() -> literatureSearchService.search(stranger.getId(), project.getId(), request))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("search: lỗi từ nhà cung cấp thì ghi nhận FAILED và báo lỗi")
    void search_marksFailedWhenProviderFails() {
        when(aiScholarClient.search(eq("openalex"), anyString(), anyInt(), anyInt()))
                .thenThrow(new RuntimeException("OpenAlex timeout"));
        LiteratureSearchRequest request = new LiteratureSearchRequest("transformer", null, 25, 1, "openalex");

        assertThatThrownBy(() -> literatureSearchService.search(owner.getId(), project.getId(), request))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("Search failed");
    }

    @Test
    @DisplayName("listByProject: chỉ trả về lượt tìm của dự án người dùng sở hữu")
    void listByProject_scopedToOwner() {
        mockProviderReturnsTwoPapers();
        literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest("transformer", null, 25, 1, "openalex"));

        List<LiteratureSearchSummary> summaries = literatureSearchService.listByProject(owner.getId(), project.getId());

        assertThat(summaries).hasSize(1);
        assertThat(summaries.get(0).resultCount()).isEqualTo(2);
        assertThat(summaries.get(0).provider()).isEqualTo("openalex");
        assertThatThrownBy(() -> literatureSearchService.listByProject(stranger.getId(), project.getId()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("getById: người khác không đọc được lượt tìm của dự án này")
    void getById_rejectsForeignUser() {
        mockProviderReturnsTwoPapers();
        LiteratureSearchResponse created = literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest("transformer", null, 25, 1, "openalex"));
        UUID searchId = created.id();

        assertThat(literatureSearchService.getById(owner.getId(), searchId).id()).isEqualTo(searchId);
        assertThatThrownBy(() -> literatureSearchService.getById(stranger.getId(), searchId))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("search: khoảng trắng trong tham số bị chuẩn hoá")
    void search_normalisesProviderAndQuery() {
        mockProviderReturnsTwoPapers();
        LiteratureSearchRequest request = new LiteratureSearchRequest("  transformer  ", null, 25, 1, "OpenAlex");

        LiteratureSearchResponse response = literatureSearchService.search(owner.getId(), project.getId(), request);

        assertThat(response.query()).isEqualTo("transformer");
    }

    @Test
    @DisplayName("search: không truyền query thì lấy từ problem profile của dự án")
    void search_fallsBackToProblemProfile() {
        // Không có problem profile và không có query -> phai bao loi
        LiteratureSearchRequest request = new LiteratureSearchRequest(null, null, 25, 1, "openalex");

        assertThatThrownBy(() -> literatureSearchService.search(owner.getId(), project.getId(), request))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Query is required");
    }
}
