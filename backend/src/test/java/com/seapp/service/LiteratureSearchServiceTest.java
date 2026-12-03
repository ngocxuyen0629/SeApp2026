package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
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
import org.springframework.test.context.transaction.TestTransaction;

import com.seapp.client.AiScholarClient;
import com.seapp.dto.BenchmarkSota;
import com.seapp.dto.BenchmarkBaseline;
import com.seapp.dto.LiteratureSearchRequest;
import com.seapp.dto.LiteratureSearchResponse;
import com.seapp.dto.LiteratureSearchSummary;
import com.seapp.dto.PaperMetadata;
import com.seapp.dto.SearchResultItem;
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
import com.seapp.repository.ProjectPaperRepository;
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
    private ProjectPaperRepository projectPaperRepository;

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

    @Autowired
    private tools.jackson.databind.ObjectMapper json;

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

    private void mockProviderReturnsTwoPapers() {
        when(aiScholarClient.search(anyString(), anyString(), anyInt(), anyInt())).thenReturn(List.of(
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
    void benchmarkDiscoveryUsesTheConfirmedProfileAndRejectsUndiscoveredChoices() {
        var profile = confirmedProfile("agent evaluation", "Use the original test split");
        var choice = new AiScholarClient.BenchmarkChoice(Map.of("name", "WebArena", "task", "Web agents"),
                "Find agent benchmarks", "Agentic AI", true, Map.of("topic", "Web agents"));
        when(aiScholarClient.discoverBenchmarks(eq("agent evaluation"), eq(project.getOriginalIdea()),
                eq((Map<?, ?>) profile.getProfileData().get("fields")), eq(null))).thenReturn(List.of(choice));

        assertThatThrownBy(() -> literatureSearchService.findBenchmarks(stranger.getId(), project.getId()))
                .isInstanceOf(ResourceNotFoundException.class);
        assertThat(literatureSearchService.findBenchmarks(owner.getId(), project.getId())).containsExactly(choice);
        var tampered = new AiScholarClient.BenchmarkChoice(choice.plan(), "Unrelated scope", choice.scope(),
                true, choice.fields());
        assertThatThrownBy(() -> literatureSearchService.startBenchmark(owner.getId(), project.getId(), tampered))
                .isInstanceOf(com.seapp.exception.ApiException.class);
        assertThat(literatureSearchService.listByProject(owner.getId(), project.getId())).isEmpty();
    }

    @Test
    void selectedBenchmarkReturnsImmediatelyAndPersistsProgressWithoutAutoLinking() throws Exception {
        var profile = confirmedProfile("agent evaluation", "Use the original test split");
        var ownerId = owner.getId();
        var strangerId = stranger.getId();
        var projectId = project.getId();
        TestTransaction.flagForCommit();
        TestTransaction.end();

        var choice = new AiScholarClient.BenchmarkChoice(Map.of("name", "WebArena", "task", "Web agents"),
                "Find agent benchmarks", "Agentic AI", true);
        when(aiScholarClient.discoverBenchmarks(anyString(), anyString(), any(), any())).thenReturn(List.of(choice));
        var paper = new PaperMetadata("arxiv", "2601.00099", "Explorer fixture paper", List.of("A"),
                2026, null, null, "https://arxiv.org/abs/2601.00099", "", 0, "{}");
        var ids = List.of(paper.externalId());
        var partial = new AiScholarClient.BenchmarkResults(List.of(paper), ids, ids, List.of(), List.of());
        var baseline = new BenchmarkBaseline("WebArena", "Web agents", List.of(
                new BenchmarkBaseline.Measurement(paper.title(), "Cedar", "Accuracy", "test", "Standard",
                        "81.5", "%", "https://arxiv.org/pdf/2601.00099#page=2", 2, "Table 1", "Cedar 81.5", List.of())));
        var terminal = new AiScholarClient.BenchmarkResults(List.of(paper), ids, ids, List.of(), List.of(baseline));
        var published = new java.util.concurrent.CountDownLatch(1);
        var release = new java.util.concurrent.CountDownLatch(1);
        when(aiScholarClient.streamBenchmarkSearch(anyString(), anyString(), any(), any(), any(), anyInt(), any(),
                eq(choice), any(), any())).thenAnswer(call -> {
            java.util.function.Consumer<AiScholarClient.BenchmarkResults> progress = call.getArgument(9);
            progress.accept(partial);
            published.countDown();
            if (!release.await(10, java.util.concurrent.TimeUnit.SECONDS)) throw new IllegalStateException("Worker not released");
            return terminal;
        });

        try {
            literatureSearchService.findBenchmarks(ownerId, projectId);
            var initial = literatureSearchService.startBenchmark(ownerId, projectId, choice);
            assertThat(initial.status()).isEqualTo(SearchStatus.RUNNING);
            assertThat(initial.results()).isEmpty();
            assertThat(published.await(10, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            var running = literatureSearchService.getById(ownerId, initial.id());
            assertThat(running.status()).isEqualTo(SearchStatus.RUNNING);
            assertThat(running.results()).hasSize(1);
            assertThat(running.benchmarkBaselines()).isEmpty();

            release.countDown();
            var saved = running;
            for (int attempt = 0; attempt < 100 && saved.status() == SearchStatus.RUNNING; attempt++) {
                Thread.sleep(50);
                saved = literatureSearchService.getById(ownerId, initial.id());
            }
            assertThat(saved.status()).isEqualTo(SearchStatus.COMPLETED);
            assertThat(saved.benchmarkBaselines()).containsExactly(baseline);
            assertThat(paperService.list(ownerId, projectId)).isEmpty();
        } finally {
            release.countDown();
            TestTransaction.start();
            for (var search : searchRepository.findByProjectIdOrderByCreatedAtDesc(projectId)) {
                resultRepository.deleteAll(resultRepository.findBySearchId(search.getId()));
                searchRepository.delete(search);
            }
            paperRepository.findBySourceProviderAndExternalId(paper.sourceProvider(), paper.externalId())
                    .ifPresent(paperRepository::delete);
            profiles.deleteById(profile.getId());
            projectRepository.deleteById(projectId);
            userRepository.deleteById(ownerId);
            userRepository.deleteById(strangerId);
            TestTransaction.flagForCommit();
            TestTransaction.end();
        }
    }

    @Test
    void progressiveSearchPublishesRankedPapersAndThenScoresWithoutCreatingAnotherSearch() throws Exception {
        var profile = confirmedProfile("progressive fixture", "Use the original test split");
        project.setAutomaticLiteratureProfileId(profile.getId());
        projectRepository.saveAndFlush(project);
        var ownerId = owner.getId();
        var projectId = project.getId();
        TestTransaction.flagForCommit();
        TestTransaction.end();

        var paper = new PaperMetadata("arxiv", "2601.00001", "Progressive fixture paper", List.of("A"),
                2026, null, null, "https://arxiv.org/abs/2601.00001", "", 0, "{}");
        var ids = List.of("2601.00001");
        var partial = new AiScholarClient.BenchmarkResults(List.of(paper), ids, ids, List.of(), List.of());
        var baseline = new BenchmarkBaseline("CedarQA", "Question answering", List.of(
                new BenchmarkBaseline.Measurement(paper.title(), "Cedar", "Accuracy", "test", "Standard",
                        "81.5", "%", "https://arxiv.org/pdf/2601.00001#page=2", 2, "Table 1", "Cedar 81.5", List.of())));
        var terminal = new AiScholarClient.BenchmarkResults(List.of(paper), ids, ids, List.of(), List.of(baseline));
        var release = new java.util.concurrent.CountDownLatch(1);
        when(aiScholarClient.streamBenchmarkSearch(anyString(), anyString(), any(), any(), any(), anyInt(), any(), any(), any()))
                .thenAnswer(call -> {
                    java.util.function.Consumer<AiScholarClient.BenchmarkResults> progress = call.getArgument(8);
                    progress.accept(partial);
                    if (!release.await(10, java.util.concurrent.TimeUnit.SECONDS)) throw new IllegalStateException("Test did not release worker");
                    progress.accept(terminal);
                    return terminal;
                });

        try {
            var first = literatureSearchService.firstAutomaticResults(ownerId, projectId);
            assertThat(first.status()).isEqualTo(SearchStatus.RUNNING);
            assertThat(first.results()).hasSize(1);
            assertThat(first.benchmarkBaselines()).isEmpty();
            assertThat(literatureSearchService.firstAutomaticResults(ownerId, projectId).id()).isEqualTo(first.id());
            release.countDown();
            LiteratureSearchResponse saved = first;
            for (int attempt = 0; attempt < 100 && saved.status() == SearchStatus.RUNNING; attempt++) {
                Thread.sleep(50);
                saved = literatureSearchService.getById(ownerId, first.id());
            }
            assertThat(saved.status()).isEqualTo(SearchStatus.COMPLETED);
            assertThat(saved.results()).hasSize(1);
            assertThat(saved.benchmarkBaselines()).containsExactly(baseline);
            assertThat(literatureSearchService.listByProject(ownerId, projectId)).hasSize(1);
            verify(aiScholarClient).streamBenchmarkSearch(anyString(), anyString(), any(), any(), any(), anyInt(), any(), any(), any());
        } finally {
            release.countDown();
            TestTransaction.start();
            projectPaperRepository.deleteAll(projectPaperRepository.findByProjectId(projectId));
            for (var search : searchRepository.findByProjectIdOrderByCreatedAtDesc(projectId)) {
                resultRepository.deleteAll(resultRepository.findBySearchId(search.getId()));
                searchRepository.delete(search);
            }
            paperRepository.findBySourceProviderAndExternalId(paper.sourceProvider(), paper.externalId())
                    .ifPresent(paperRepository::delete);
            profiles.deleteById(profile.getId());
            projectRepository.deleteById(projectId);
            userRepository.deleteById(ownerId);
            userRepository.deleteById(stranger.getId());
            TestTransaction.flagForCommit();
            TestTransaction.end();
        }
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
        when(aiScholarClient.search("semanticscholar", query, 20, 1, cutoff, false, false, null)).thenReturn(List.of(
                new PaperMetadata("openalex", "W1", "Older", List.of(), 2018, null, null, null, null, 1, null),
                new PaperMetadata("openalex", "W2", "In scope", List.of(), 2019, null, null, null, null, 2, null),
                new PaperMetadata("openalex", "W3", "Unknown year", List.of(), null, null, null, null, null, 3, null)));

        var result = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());
        var replay = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());

        verify(aiScholarClient).search("semanticscholar", query, 20, 1, cutoff, false, false, null);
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
    void automaticSearchKeepsThreeStagesAndLinksOnlyRankedPapers() {
        var confirmed = confirmedProfile("word problem solving", "English research papers");
        project.setAutomaticLiteratureProfileId(confirmed.getId());
        projectRepository.saveAndFlush(project);
        var candidates = List.of(
                new PaperMetadata("semanticscholar", "a", "First screened", List.of(), 2023, null, null, null, null, 1, null),
                new PaperMetadata("semanticscholar", "b", "Needs review", List.of(), 2024, null, null, null, null, 2,
                        "{\"m3FullTextSource\":\"unavailable\"}"),
                new PaperMetadata("semanticscholar", "c", "Top paper", List.of(), 2025, null, null, null, "Abstract", 3,
                        "{\"m3FullTextSource\":\"abstract_only\"}"));
        var savedEvidence = new BenchmarkSota("GSM8K", "Math", null, null, "not_found", false,
                List.of(), List.of(), null, List.of());
        when(aiScholarClient.benchmarkSearch(eq("word problem solving"), anyString(), any(), eq(null), eq(20), eq(confirmed.getId())))
                .thenReturn(new AiScholarClient.BenchmarkResults(candidates, List.of("a", "c"), List.of("c"), List.of(savedEvidence)));

        var search = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());
        var screened = literatureSearchService.getById(owner.getId(), search.id(), LiteratureSearchService.View.SCREENED);
        var verified = literatureSearchService.getById(owner.getId(), search.id(), LiteratureSearchService.View.VERIFIED);

        assertThat(screened.results()).extracting(item -> item.paper().title()).containsExactly("First screened", "Needs review", "Top paper");
        assertThat(screened.results()).extracting(SearchResultItem::fullTextSource).containsExactly(null, "unavailable", "abstract_only");
        assertThat(search.results()).extracting(SearchResultItem::fullTextSource).containsExactly("abstract_only");
        assertThat(verified.results()).extracting(SearchResultItem::fullTextSource).containsExactly(null, "abstract_only");
        assertThat(verified.results()).extracting(item -> item.paper().title()).containsExactly("First screened", "Top paper");
        assertThat(literatureSearchService.getById(owner.getId(), search.id()).results())
                .extracting(item -> item.paper().title()).containsExactly("Top paper");
        var reloaded = new tools.jackson.databind.ObjectMapper().valueToTree(
                literatureSearchService.getById(owner.getId(), search.id()));
        assertThat(reloaded.path("benchmarkSota").path(0).path("benchmark").asText()).isEqualTo("GSM8K");
        assertThat(paperService.list(owner.getId(), project.getId()))
                .extracting(item -> item.paper().title()).containsExactly("Top paper");
        assertThat(literatureSearchService.listByProject(owner.getId(), project.getId()).getFirst().benchmarkSearch()).isTrue();
        assertThatThrownBy(() -> literatureSearchService.getById(stranger.getId(), search.id(), LiteratureSearchService.View.SCREENED))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void automaticBenchmarkSearchUsesScopeSpecificDatesForModernResponses(boolean modern) {
        var query = "compare agents and decision models separately";
        var confirmed = confirmedProfile(query, "Agentic AI papers published since 2025.");
        project.setAutomaticLiteratureProfileId(confirmed.getId());
        projectRepository.saveAndFlush(project);
        var paper = new PaperMetadata("semanticscholar", "decision", "Decision models paper", List.of(),
                2022, null, null, null, null, 1, null);
        when(aiScholarClient.benchmarkSearch(eq(query), anyString(), any(), eq(null),
                eq(LocalDate.of(2025, 1, 1)), eq(20), eq(confirmed.getId())))
                .thenReturn(new AiScholarClient.BenchmarkResults(List.of(paper), List.of("decision"),
                        List.of("decision"), List.of(), modern ? List.of() : null));

        var result = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());

        assertThat(result.results()).extracting(item -> item.paper().title())
                .containsExactlyElementsOf(modern ? List.of("Decision models paper") : List.of());
        if (modern) {
            assertThat(result.benchmarkBaselines()).isEmpty();
            assertThat(literatureSearchService.listByProject(owner.getId(), project.getId()).getFirst().benchmarkSearch())
                    .isTrue();
        }
    }

    @Test
    void benchmarkSnapshotSurvivesFallbackBibliography() {
        var confirmed = confirmedProfile("word problem solving", "English research papers");
        project.setAutomaticLiteratureProfileId(confirmed.getId());
        projectRepository.saveAndFlush(project);
        var snapshot = new BenchmarkSota("GSM8K", "Solve word problems", "Original paper",
                "https://example.org/seed", "not_found", false,
                List.of(new BenchmarkSota.Window("2024-01-01", "2024-12-31")), List.of(), null, List.of());
        when(aiScholarClient.benchmarkSearch(eq("word problem solving"), anyString(), any(), eq(null), eq(20), eq(confirmed.getId())))
                .thenReturn(new AiScholarClient.BenchmarkResults(List.of(), List.of(), List.of(), List.of(snapshot)));
        when(aiScholarClient.search("semanticscholar", "word problem solving", 20, 1)).thenReturn(List.of(
                new PaperMetadata("semanticscholar", "paper", "Fallback paper", List.of(),
                        2025, null, null, null, null, 0, null)));

        var result = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());

        assertThat(result.results()).extracting(item -> item.paper().title()).containsExactly("Fallback paper");
        assertThat(searchRepository.findById(result.id()).orElseThrow().getBenchmarkSota()).containsExactly(snapshot);
    }

    @ParameterizedTest
    @ValueSource(strings = {"legacy", "empty", "populated"})
    void benchmarkBaselinesSurviveBibliographyFallbackAndReload(String kind) {
        var confirmed = confirmedProfile("word problem solving", "English research papers");
        project.setAutomaticLiteratureProfileId(confirmed.getId());
        projectRepository.saveAndFlush(project);
        var baselines = switch (kind) {
            case "populated" -> """
                    [{"benchmark":"GSM8K","task":"Solve word problems","results":[{
                      "paper_title":"Reported paper","model":"Fixture-7B","metric":"accuracy","split":"test",
                      "protocol":"zero-shot","score":"92.50","unit":"%","source_url":"https://example.org/paper",
                      "page":5,"table":"Table 2","quote":"Fixture-7B | 92.50",
                      "protocol_source_urls":["https://example.org/protocol"]
                    }]}]
                    """;
            case "empty" -> "[]";
            default -> "null";
        };
        var payload = "{\"candidates\":[],\"verified\":[],\"ranked\":[]"
                + (kind.equals("legacy") ? "" : ",\"baselines\":" + baselines) + "}";
        when(aiScholarClient.benchmarkSearch(eq("word problem solving"), anyString(), any(), eq(null), eq(20), eq(confirmed.getId())))
                .thenReturn(json.readValue(payload, AiScholarClient.BenchmarkResults.class));
        when(aiScholarClient.search("semanticscholar", "word problem solving", 20, 1))
                .thenReturn(kind.equals("populated") ? List.of() : List.of(
                        new PaperMetadata("semanticscholar", "paper", "Fallback paper", List.of(),
                                2025, null, null, null, null, 0, null)));

        var result = literatureSearchService.searchAfterClarification(owner.getId(), project.getId());
        entityManager.flush();
        entityManager.clear();

        var reloaded = literatureSearchService.getById(owner.getId(), result.id(), LiteratureSearchService.View.VERIFIED);
        var expected = json.readTree(baselines);
        assertThat(json.valueToTree(result).path("benchmarkBaselines")).isEqualTo(expected);
        assertThat(json.valueToTree(reloaded).path("benchmarkBaselines")).isEqualTo(expected);
        var summary = literatureSearchService.listByProject(owner.getId(), project.getId()).getFirst();
        assertThat(result.results()).extracting(item -> item.paper().title())
                .containsExactlyElementsOf(kind.equals("populated") ? List.of() : List.of("Fallback paper"));
        assertThat(reloaded.results()).isEmpty();
        assertThat(summary.benchmarkSearch()).isEqualTo(kind.equals("populated"));
        assertThat(summary.benchmarks()).isEqualTo(kind.equals("populated") ? List.of("GSM8K") : List.of());
    }

    @Test
    void explicitSearchCombinesConfirmedAndRequestedCutoffsWithoutChangingQueryOrRanking() {
        confirmedProfile("profile query", "Include only papers published from 2019 onward; "
                + "exclude papers published after 2020; datasets from 2024 are preferred.");
        var profileCutoff = LocalDate.of(2019, 1, 1);
        var laterCutoff = LocalDate.of(2021, 6, 1);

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

        literatureSearchService.search(owner.getId(), project.getId(),
                new LiteratureSearchRequest("my query", null, 5, 1, "openalex"));

        verify(aiScholarClient).search("openalex", "my query", 5, 1);
    }

    @Test
    void keepsProviderRankAndCitationCountsEvenWithOlderPaperMetadata() {
        paperRepository.save(com.seapp.entity.Paper.builder().title("Existing paper").doi("10.1000/one")
                .authors("[]").citationCount(1).build());
        var cutoff = java.time.LocalDate.of(2023, 11, 23);
        when(aiScholarClient.search("openalex", "sleep", 5, 1, cutoff, false, true, 20)).thenReturn(List.of(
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
                .hasMessage(LiteratureSearchService.SOURCE_UNAVAILABLE);
    }

    @Test
    @DisplayName("search: nguồn tài liệu giới hạn lượt gọi (AI trả 503) thì báo thử lại sau ít phút")
    void search_explainsRateLimitedSource() {
        when(aiScholarClient.search(eq("openalex"), anyString(), anyInt(), anyInt()))
                .thenThrow(org.springframework.web.client.HttpServerErrorException.create(
                        org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE, "Service Unavailable", null, null, null));
        LiteratureSearchRequest request = new LiteratureSearchRequest("transformer", null, 25, 1, "openalex");

        assertThatThrownBy(() -> literatureSearchService.search(owner.getId(), project.getId(), request))
                .isInstanceOf(com.seapp.exception.AiServiceException.class)
                .hasMessage(LiteratureSearchService.SOURCE_BUSY);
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
