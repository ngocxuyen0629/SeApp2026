package com.seapp.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClientException;
import com.seapp.client.ClarificationClient;
import com.seapp.dto.BenchmarkBaseline;
import com.seapp.dto.BenchmarkSota;
import com.seapp.entity.LiteratureSearch;
import com.seapp.enums.SearchStatus;
import com.seapp.repository.LiteratureSearchRepository;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.entity.Paper;
import com.seapp.entity.PaperAnalysis;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.Evidence;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchDirection;
import com.seapp.enums.ExtractionStatus;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.RelevanceStatus;
import com.seapp.exception.ApiException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.PaperAnalysisRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchDirectionRepository;
import jakarta.persistence.EntityManager;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest
@Transactional
class WorkspaceReportServiceTest {
    @Autowired WorkspaceReportService service;
    @Autowired UserRepository users;
    @Autowired ResearchProjectRepository projects;
    @Autowired EntityManager em;
    @Autowired ObjectMapper json;
    @Autowired PaperRepository paperRows;
    @Autowired PaperAnalysisRepository analyses;
    @Autowired ProjectPaperRepository links;
    @Autowired EvidenceRepository evidence;
    @Autowired com.seapp.repository.GapEvidenceRepository gapEvidence;
    @Autowired com.seapp.repository.GapVerificationSnapshotRepository verificationSnapshots;
    @Autowired com.seapp.repository.WorkspaceChatTurnRepository turns;
    @Autowired LiteratureSearchRepository searches;
    @Autowired com.seapp.repository.LiteratureSearchResultRepository searchResults;
    @Autowired ResearchGapRepository gapRows;
    @Autowired ResearchDirectionRepository directionRows;
    @Autowired org.springframework.web.context.WebApplicationContext web;
    @Autowired com.seapp.security.JwtUtils jwt;
    @MockitoBean ClarificationClient ai;
    @MockitoBean LiteratureSearchService literature;
    UUID user;
    UUID project;

    @BeforeEach void setup() {
        var owner = users.save(User.builder().email(UUID.randomUUID() + "@test.local").password("unused-test-hash").displayName("Test").build());
        user = owner.getId();
        project = projects.save(ResearchProject.builder().user(owner).title("Report fixture").originalIdea("Synthetic research").build()).getId();
        when(ai.report(eq(project), any())).thenReturn(json.valueToTree(java.util.Map.of("analysis", "Không có dữ liệu để kết luận.")));
    }

    @Test void persistsAnImmutableResponseAndReplaysTheSameRequest() {
        var request = UUID.randomUUID();
        var first = service.reply(user, project, request, "/compare focus", "matrix", "No papers");
        em.flush(); em.clear();
        assertThat(service.messages(user, project)).containsExactly(first);
        var replay = service.reply(user, project, request, "/compare focus", "matrix", "Changed note");
        assertThat(replay).isEqualTo(first);
        assertThat(first.text()).contains("| Bài báo |", "Không có dữ liệu", "0/0", "No papers");
        verify(ai, times(1)).report(eq(project), any());
        assertThatThrownBy(() -> service.reply(user, project, request, "different", "matrix", "")).isInstanceOf(ApiException.class);
    }

    @ParameterizedTest
    @ValueSource(strings = {"legacy", "submission_month", "all_windows", "leaderboard", "visual_pending"})
    void compareUsesPersistedBenchmarkLeaderWithoutAnalyzedPapers(String scope) throws Exception {
        boolean leaderboardDate = "submission_month".equals(scope);
        boolean officialBoard = "leaderboard".equals(scope);
        boolean visualPending = "visual_pending".equals(scope);
        var measurement = new BenchmarkSota.Measurement("Atlas paper", "https://example.org/atlas", 8,
                leaderboardDate || officialBoard ? null : "2025-03-14", true, "Atlas", "mIoU", "test", "official protocol",
                "81.5", "%", "higher", "Atlas reports 81.5% mIoU on the test split.",
                "The official protocol was followed.", 1, leaderboardDate ? "2025-05" : null,
                java.util.List.of("https://example.org/evaluation.json"));
        var snapshot = new BenchmarkSota("Benchmark X", "Image segmentation", "Original paper",
                "https://example.org/original", visualPending ? "incomplete" : "found", false,
                java.util.List.of(new BenchmarkSota.Window("2025-01-01", "2025-12-31")),
                visualPending ? java.util.List.of() : java.util.List.of(measurement), "legacy".equals(scope) ? null : scope,
                visualPending ? java.util.List.of(new BenchmarkSota.VisualObservation("Atlas paper",
                        "https://example.org/atlas", 8, "Atlas", "mIoU", "81.5", "%", "official protocol"))
                        : java.util.List.of());
        var other = new BenchmarkSota("GSM8K", "Math", "GSM8K paper", null, "not_found", false,
                java.util.List.of(), java.util.List.of(), null, java.util.List.of());
        var selected = searches.saveAndFlush(LiteratureSearch.builder().project(projects.getReferenceById(project))
                .queryText("Cityscapes search").status(SearchStatus.COMPLETED).benchmarkSearch(true)
                .createdAt(Instant.parse("2026-11-01T00:00:00Z"))
                .benchmarkSota(java.util.List.of(snapshot, other)).build());
        searches.saveAndFlush(LiteratureSearch.builder().project(projects.getReferenceById(project))
                .queryText("newer GSM8K search").status(SearchStatus.COMPLETED).benchmarkSearch(true)
                .createdAt(Instant.parse("2026-11-02T00:00:00Z"))
                .benchmarkSota(java.util.List.of(other)).build());
        em.clear();

        String report = service.reply(user, project, UUID.randomUUID(), "/compare SOTA", "matrix", "", null, null,
                new WorkspaceReportService.BenchmarkSelection(selected.getId(), "Benchmark X")).text();
        String scopeText = switch (scope) {
            case "submission_month" -> "theo tháng nộp";
            case "all_windows" -> "qua các khoảng thời gian";
            case "leaderboard" -> "bảng xếp hạng chính thức";
            case "visual_pending" -> "Quan sát từ PDF cần xác minh";
            default -> "cửa sổ gần nhất";
        };
        assertThat(report)
                .contains("Benchmark X", "Atlas", "81.5%", "2025-01-01", "2025-12-31",
                        "https://example.org/original", "https://example.org/atlas", "0/0")
                .contains(visualPending ? "tr. 8" : leaderboardDate ? "nộp bảng xếp hạng 2025-05"
                        : officialBoard ? "(bảng xếp hạng" : "2025-03-14")
                .contains(scopeText)
                .doesNotContain("GSM8K");
        if (visualPending) assertThat(report)
                .contains("M3 chưa xác minh được kết quả dẫn đầu trong phạm vi tìm kiếm.")
                .doesNotContain("| Hạng |", "Lượt tìm M3 chưa hoàn tất.");
        else assertThat(report).contains("https://example.org/evaluation.json");
        verify(ai).report(eq(project), argThat(body -> body.path("snapshot").asText().contains("81.5%")));
    }

    @Test void legacyBenchmarkSelectionDoesNotActivateWorkspaceBenchmarkCompare() throws Exception {
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.webAppContextSetup(web)
                .apply(org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity()).build();
        var response = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                .post("/api/projects/" + project + "/chat/report")
                .header("Authorization", "Bearer " + jwt.generateToken(users.findById(user).orElseThrow()))
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                .content(json.writeValueAsString(java.util.Map.of("requestId", UUID.randomUUID(), "text", "/compare SOTA",
                        "section", "matrix", "executionNote", "",
                         "benchmarkSelection", java.util.Map.of("searchId", UUID.randomUUID(), "benchmark", "Benchmark X")))))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isOk())
                .andReturn().getResponse();
        String report = json.readTree(response.getContentAsByteArray()).path("data").path("text").asText();
        assertThat(report).contains("| Bài báo |", "0/0").doesNotContain("Benchmark X");
        verify(ai, never()).compareCodeMode(any());
    }

    @Test void checksOwnershipBeforeReadingHistoryOrSendingContext() {
        var stranger = UUID.randomUUID();
        assertThatThrownBy(() -> service.messages(stranger, project)).isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> service.reply(stranger, project, UUID.randomUUID(), "x", "gaps", "")).isInstanceOf(ResourceNotFoundException.class);
        verifyNoInteractions(ai);
    }

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void optsIntoCodeModeForTheSelectedSearchAndPreservesFallbackAndReplay(boolean modern) {
        var benchmark = new BenchmarkSota("Cityscapes", "Segmentation", "Origin", null,
                "not_found", false, java.util.List.of(), java.util.List.of(), null, java.util.List.of());
        var baselines = java.util.List.of(new BenchmarkBaseline("Cityscapes", "Segmentation", java.util.List.of(
                new BenchmarkBaseline.Measurement("Baseline paper", "Fixture-7B", "mIoU", "test", "official test",
                        "84.10", "%", "https://example.org/baseline", 12, "Table 3", "Fixture-7B 84.10",
                        java.util.List.of("https://example.org/protocol")))));
        var search = searches.saveAndFlush(LiteratureSearch.builder().project(projects.getReferenceById(project))
                .queryText("Cityscapes").status(SearchStatus.COMPLETED).benchmarkSearch(true)
                .benchmarkSota(java.util.List.of(benchmark)).benchmarkBaselines(modern ? baselines : null).build());
        var atlas = paperRows.save(Paper.builder().title("Atlas").authors("[]").doi("10.5555/atlas").build());
        var cedar = paperRows.save(Paper.builder().title("Cedar").authors("[]").doi("10.5555/cedar").build());
        var beacon = paperRows.save(Paper.builder().title("Beacon").authors("[]").doi("10.5555/beacon").build());
        for (var paper : java.util.List.of(atlas, cedar, beacon)) {
            links.save(ProjectPaper.builder().project(projects.getReferenceById(project)).paper(paper)
                    .relevanceStatus(paper == beacon ? RelevanceStatus.UNREVIEWED : RelevanceStatus.SELECTED).build());
        }
        searchResults.saveAndFlush(com.seapp.entity.LiteratureSearchResult.builder().search(search).paper(atlas)
                .id(new com.seapp.entity.LiteratureSearchResult.LiteratureSearchResultId(search.getId(), atlas.getId()))
                .rawResult("{\"m3DocumentUrl\":\"https://example.org/atlas.pdf\"}").build());
        em.clear();
        var selection = new WorkspaceReportService.BenchmarkSelection(search.getId(), "Cityscapes");
        var request = UUID.randomUUID();
        org.springframework.test.util.ReflectionTestUtils.setField(service, "codeModeEnabled", true);
        try {
            when(ai.compareCodeMode(any())).thenReturn(json.readTree("""
                    {"report":{"analysis":"Cedar đạt 83.7%% [E1].","table":"| Code Mode |",
                    "sources":{"E1":{"paper":"%s","quote":"Cedar (Ours) | 83.7","source_url":"https://example.org/cedar"}}}}
                    """.formatted(cedar.getId())));
            var turn = service.reply(user, project, request, "/compare Cityscapes", "matrix", "", null, null, selection);
            assertThat(turn.text()).contains("Code Mode", "83.7%", "#report-evidence-E1");
            if (modern) {
                assertThat(turn.text()).contains("Fixture-7B", "84.10%", "https://example.org/baseline",
                        "https://example.org/protocol");
            } else {
                assertThat(turn.text()).doesNotContain("Kết quả benchmark đã lưu từ M3");
            }
            assertThat(turn.evidenceReferences()).singleElement().satisfies(source -> {
                assertThat(source.title()).isEqualTo("Cedar");
                assertThat(source.quote()).isEqualTo("Cedar (Ours) | 83.7");
            });
            assertThat(service.reply(user, project, request, "/compare Cityscapes", "matrix", "", null, null, selection))
                    .isEqualTo(turn);
            verify(ai).compareCodeMode(argThat(body -> body.path("benchmark").asText().equals("Cityscapes")
                    && body.path("papers").size() == 2
                    && body.path("papers").toString().contains(atlas.getId().toString())
                    && body.path("papers").toString().contains("https://example.org/atlas.pdf")
                    && body.path("papers").toString().contains(cedar.getId().toString())
                    && !body.path("papers").toString().contains(beacon.getId().toString())
                    && !body.has("verified_papers")));
            verify(ai, never()).report(any(), any());
            when(ai.compareCodeMode(any())).thenThrow(new RestClientException("Cache unavailable"));
            var fallback = service.reply(user, project, UUID.randomUUID(), "/compare Cityscapes", "matrix", "",
                    null, null, selection);
            if (modern) {
                assertThat(fallback.text()).contains("Fixture-7B", "84.10%", "https://example.org/baseline");
            } else {
                assertThat(fallback.text()).contains("Kết quả benchmark đã lưu từ M3", "Không có dữ liệu");
            }
        } finally {
            org.springframework.test.util.ReflectionTestUtils.setField(service, "codeModeEnabled", false);
        }
    }

    @Test void savesTheRealTableWithAnExplicitWarningWhenTheWriterFails() {
        when(ai.report(eq(project), any())).thenThrow(new RestClientException("private provider detail"));
        var response = service.reply(user, project, UUID.randomUUID(), "/directions", "directions", "No directions");
        assertThat(response.text()).contains("Chưa tạo được phần nhận xét AI", "| Hướng nghiên cứu |").doesNotContain("private provider");
        assertThat(service.messages(user, project)).containsExactly(response);
    }

    @Test void keepsInlineCitationsAndGroundedAnalysisAfterUnderlyingDataChanges() {
        var p = projects.findById(project).orElseThrow();
        var paper = paperRows.save(Paper.builder().title("A | paper").authors("[]").abstractText("Synthetic abstract").doi("10.test/example").build());
        links.save(ProjectPaper.builder().project(p).paper(paper).relevanceStatus(RelevanceStatus.SELECTED).build());
        var analysis = analyses.save(PaperAnalysis.builder().project(p).paper(paper).methodology("RCT").researchObjective("Objective beyond the short table")
                .mainFindings("Original result").extractionStatus(ExtractionStatus.COMPLETED).build());
        var quote = evidence.save(Evidence.builder().project(p).paper(paper).paperAnalysis(analysis).evidenceText("Original quote")
                .sourceLocation("{\"field\":\"methodology\",\"location\":\"Methods p.2\"}").build());
        when(ai.report(eq(project), any())).thenReturn(json.valueToTree(java.util.Map.of("analysis", "Nhận xét về RCT [E1].")));
        var response = service.reply(user, project, UUID.randomUUID(), "/compare methods", "matrix", "Already analyzed");
        assertThat(response.text()).contains("A \\| paper", "RCT [E1]", "Nhận xét về RCT [E1].",
                        "[E1]: #report-evidence-E1", "Original result", "abstract\\_only")
                .doesNotContain("Trích dẫn đã lưu", quote.getId().toString(), "Original quote");
        assertThat(json.valueToTree(response).path("evidenceReferences")).isEqualTo(json.readTree("""
                [{"label":"E1","title":"A | paper","claim":"RCT","quote":"Original quote",
                  "url":"https://doi.org/10.test/example"}]
                """));
        analysis.setMainFindings("Changed result"); analyses.saveAndFlush(analysis);
        quote.setEvidenceText("Changed quote"); evidence.saveAndFlush(quote);
        em.clear();
        var saved = service.messages(user, project).getFirst();
        assertThat(saved).isEqualTo(response);
        verify(ai).report(eq(project), argThat(body -> body.path("question").asText().equals("/compare methods")
                && body.path("context").asText().contains("Original quote")
                && body.path("context").asText().contains("Methods p.2")
                && body.path("context").asText().contains("Objective beyond the short table")));
    }

    @Test void readsAndReplaysTheOriginalMarkdownFromAnOlderReport() {
        var p = projects.findById(project).orElseThrow();
        var request = UUID.randomUUID();
        var original = "RCT [E1]\n\n### Trích dẫn đã lưu\n\n- **E1** — Original quote";
        turns.saveAndFlush(com.seapp.entity.WorkspaceChatTurn.builder().project(p).requestId(request)
                .userText("/compare").section("matrix").responseText(original).createdAt(java.time.Instant.now()).build());
        em.clear();
        var legacy = service.messages(user, project).getFirst();
        assertThat(legacy.text()).isEqualTo(original);
        assertThat(json.valueToTree(legacy).path("evidenceReferences").isNull()
                || json.valueToTree(legacy).path("evidenceReferences").isMissingNode()).isTrue();
        assertThat(service.reply(user, project, request, "/compare", "matrix", "").text()).isEqualTo(original);
        verifyNoInteractions(ai);
    }

    @Test void storesM6SnapshotSummaryAndStreamedEvidenceReferences() throws Exception {
        var p = projects.findById(project).orElseThrow();
        var gap = gapRows.save(ResearchGap.builder().project(p).title("Long-term retention").description("Follow-up").build());
        var context = evidence.save(Evidence.builder().project(p).evidenceText("The study focuses on retention.")
                .sourceLocation("""
                        {"m6RunId":"stored-run","title":"External study","url":"https://example.org/study",
                         "claim":"The study focuses on retention.","abstractOnly":true}
                        """).build());
        var quoted = evidence.save(Evidence.builder().project(p).evidenceText("Follow-up was reported.")
                .sourceLocation("""
                        {"m6RunId":"stored-run","title":"Follow-up study","doi":"10.test/followup",
                         "claim":"Follow-up was reported.","quote":"We measured retention in week six."}
                        """).build());
        var otherRun = evidence.save(Evidence.builder().project(p).evidenceText("An unrelated verification run.")
                .sourceLocation("""
                        {"m6RunId":"other","title":"Other run source","claim":"An unrelated verification run."}
                        """).build());
        for (var item : java.util.List.of(context, quoted, otherRun)) {
            gapEvidence.save(com.seapp.entity.GapEvidence.builder().gap(gap).evidence(item)
                    .relationshipType(com.seapp.enums.RelationType.CONTEXTUAL).build());
        }
        var paper = paperRows.save(Paper.builder().title("Original source").authors("[]").build());
        var original = evidence.save(Evidence.builder().project(p).paper(paper).evidenceText("Only a two-week follow-up.")
                .sourceLocation("{\"field\":\"limitations\"}").build());
        gapEvidence.save(com.seapp.entity.GapEvidence.builder().gap(gap).evidence(original)
                .explanation("The short follow-up limits the evidence on retention.")
                .relationshipType(com.seapp.enums.RelationType.CONTEXTUAL).build());
        var turn = service.reply(user, project, UUID.randomUUID(), "/gaps", "gaps", "Existing candidates");
        assertThat(turn.text()).contains(
                "External study — Nhận xét AI: The study focuses on retention.",
                "[Nguồn](https://example.org/study)",
                "Follow-up study — Nhận xét AI: Follow-up was reported.",
                "Trích nguyên văn từ tóm tắt: We measured retention in week six.",
                "[Nguồn](https://doi.org/10.test/followup)")
                .doesNotContain("Trích nguyên văn từ tóm tắt: The study focuses on retention.", context.getId().toString());

        for (int i = 1; i <= 20; i++) {
            gapRows.save(ResearchGap.builder().project(p).title("Newer gap " + i).description("Candidate")
                    .createdAt(gap.getCreatedAt().plusSeconds(i)).build());
        }
        var currentRun = UUID.randomUUID();
        var startedAt = java.time.Instant.now();
        verificationSnapshots.save(com.seapp.entity.GapVerificationSnapshot.builder().id(currentRun).gapId(gap.getId())
                .status("COMPLETED").startedAt(startedAt).expiresAt(startedAt.plusSeconds(300))
                .reportJson(json.writeValueAsString(java.util.Map.of(
                        "gapTitle", "Long-term retention", "gapDescription", "Follow-up", "gapType", "EVALUATION",
                        "status", "NEEDS_REVIEW", "reasoningSummary", "Original verdict reasoning",
                        "knownLimitations", java.util.List.of("Original limitation"), "papers", java.util.List.of(
                                java.util.Map.of("evidenceId", context.getId()), java.util.Map.of("evidenceId", quoted.getId())))))
                .build());
        verificationSnapshots.save(com.seapp.entity.GapVerificationSnapshot.builder().id(UUID.randomUUID()).gapId(gap.getId())
                .status("COMPLETED").startedAt(startedAt.plusSeconds(1)).expiresAt(startedAt.plusSeconds(301))
                .reportJson(json.writeValueAsString(java.util.Map.of("papers", java.util.List.of(
                        java.util.Map.of("evidenceId", otherRun.getId())))))
                .build());
        gap.setTitle("Updated gap title");
        gap.setDescription("Updated description");
        gap.setVerificationStatus(GapVerificationStatus.CONTRADICTED);
        gap.setReasoningSummary("Updated verdict reasoning");
        gap.setKnownLimitations("[\"Updated limitation\"]");
        gapRows.saveAndFlush(gap);
        when(ai.streamResearchReport(eq(project), any(), same(json), any())).thenAnswer(call -> {
            call.<java.util.function.Consumer<String>>getArgument(3).accept("Kết quả [E1][E2][E3].");
            return "Kết quả [E1][E2][E3].";
        });
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.webAppContextSetup(web)
                .apply(org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity()).build();
        var token = jwt.generateToken(users.findById(user).orElseThrow());
        var response = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                .post("/api/projects/" + project + "/chat/report/stream")
                .header("Authorization", "Bearer " + token)
                .contentType("application/json").accept("text/event-stream")
                .content(json.writeValueAsString(java.util.Map.of("requestId", UUID.randomUUID(),
                        "text", "Kiểm chứng gap số 1", "section", "gaps", "executionNote", "Verified",
                        "verificationGapId", gap.getId(), "verificationSnapshotId", currentRun))))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isOk())
                .andReturn().getResponse();
        var events = response.getContentAsString(java.nio.charset.StandardCharsets.UTF_8).lines()
                .filter(line -> line.startsWith("data: "))
                .map(line -> json.readTree(line.substring(6))).toList();
        var report = events.getLast().path("turn");
        var writerRequest = org.mockito.ArgumentCaptor.forClass(JsonNode.class);
        verify(ai).streamResearchReport(eq(project), writerRequest.capture(), same(json), any());
        var reportContext = json.readTree(writerRequest.getValue().path("context").asText());
        assertThat(reportContext.path("verification_target").asText()).isEqualTo("Long-term retention");
        assertThat(reportContext.path("rows").get(19)).isEqualTo(json.readTree("""
                {"gap":"Long-term retention","description":"Follow-up","reasoning":"Original verdict reasoning",
                 "limitations":"Original limitation"}
                """));
        assertThat(report.path("text").asText())
                .contains("[E1]: #report-evidence-E1", "[E2]: #report-evidence-E2", "[E3]: #report-evidence-E3")
                .contains("| 20 | Long-term retention | EVALUATION /", "NEEDS\\_REVIEW | Original verdict reasoning", "Kết quả [E1] [E2] [E3].")
                .doesNotContain("Updated gap title", "CONTRADICTED", "Updated verdict reasoning",
                        "Nguồn và bằng chứng đã lưu", "We measured retention in week six.", "[E4]");
        assertThat(report.path("gapReferences")).hasSize(20);
        assertThat(report.path("gapReferences").get(19).path("id").asText()).isEqualTo(gap.getId().toString());
        assertThat(report.path("gapReferences").get(19).path("title").asText()).isEqualTo("Long-term retention");
        var references = report.path("evidenceReferences");
        assertThat(references).hasSize(3);
        for (var source : references) {
            if (source.path("title").asText().equals("External study")) {
                assertThat(source.path("claim").asText()).isEqualTo("The study focuses on retention.");
                assertThat(source.path("quote").asText(null)).isNull();
                assertThat(source.path("url").asText()).isEqualTo("https://example.org/study");
            } else if (source.path("title").asText().equals("Follow-up study")) {
                assertThat(source.path("claim").asText()).isEqualTo("Follow-up was reported.");
                assertThat(source.path("quote").asText()).isEqualTo("We measured retention in week six.");
                assertThat(source.path("url").asText()).isEqualTo("https://doi.org/10.test/followup");
            } else {
                assertThat(source.path("title").asText()).isEqualTo("Original source");
                assertThat(source.path("claim").asText()).isEqualTo("The short follow-up limits the evidence on retention.");
                assertThat(source.path("quote").asText()).isEqualTo("Only a two-week follow-up.");
                assertThat(source.path("url").asText(null)).isNull();
            }
        }
        em.clear();
        var saved = service.messages(user, project).getLast();
        JsonNode savedJson = json.valueToTree(saved);
        assertThat(savedJson).isEqualTo(report);

        var latest = service.reply(user, project, UUID.randomUUID(), "Kiểm chứng lại", "gaps", "Verified", gap.getId(), null);
        assertThat(latest.text()).contains("| 20 | Updated gap title |", "CONTRADICTED | Updated verdict reasoning");
        assertThat(latest.evidenceReferences()).extracting(com.seapp.dto.paper.ReportEvidenceReference::title)
                .containsExactlyInAnyOrder("Original source", "Other run source");
    }

    @Test void validatesTheHttpBoundaryAndRequiresAuthentication() throws Exception {
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.webAppContextSetup(web)
                .apply(org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity()).build();
        var token = jwt.generateToken(users.findById(user).orElseThrow());
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get("/api/projects/" + project + "/chat/messages"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isUnauthorized());
        mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post("/api/projects/" + project + "/chat/report")
                .header("Authorization", "Bearer " + token).contentType("application/json")
                .content("{\"requestId\":\"" + UUID.randomUUID() + "\",\"text\":\"test\",\"section\":\"unsafe\",\"executionNote\":\"\"}"))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isBadRequest());
        verifyNoInteractions(ai);
    }

    @Test void preservesCandidateStatusAndUnknownDirectionScoresInReportTables() {
        var p = projects.findById(project).orElseThrow();
        var gap = gapRows.save(ResearchGap.builder().project(p).title("Long-term retention")
                .description("Follow-up is not reported").reasoningSummary("Candidate only").build());
        directionRows.save(ResearchDirection.builder().project(p).gap(gap).title("Follow-up study")
                .problemStatement("Does it last?").rationale("Measure a longer interval").proposedMethod("Longitudinal cohort").build());
        var gapReport = service.reply(user, project, UUID.randomUUID(), "/gaps", "gaps", "Existing candidates");
        assertThat(gapReport.text()).contains("| 1 | Long-term retention |", "POTENTIAL\\_GAP", "PROPOSED", "Candidate only");
        gap.setTitle("Updated title");
        gapRows.saveAndFlush(gap);
        em.clear();
        assertThat(service.messages(user, project)).containsExactly(gapReport);
        assertThat(gapReport.gapReferences()).containsExactly(new com.seapp.dto.gap.GapReference(gap.getId(), "Long-term retention"));
        var directionReport = service.reply(user, project, UUID.randomUUID(), "/directions rationale", "directions", "Existing directions");
        assertThat(directionReport.text()).contains("Follow-up study", "Does it last?", "Chưa đánh giá / Chưa đánh giá / Chưa đánh giá", "PROPOSED")
                .doesNotContain("0 / 0 / 0");
        verify(ai).report(eq(project), argThat(body -> body.path("section").asText().equals("directions")
                && body.path("context").asText().contains("Measure a longer interval")));
    }

    @Test void streamsOnlyTheNarrativeAndPersistsTheCompleteSearchSnapshot() {
        var searchId = UUID.randomUUID();
        var requestId = UUID.randomUUID();
        var paper = new com.seapp.dto.paper.PaperDto(UUID.randomUUID(), "Evidence | title", null, null,
                2025, "Test journal", "https://example.org/source", "OpenAlex", "example", 1, "metadata_only", java.util.List.of());
        when(literature.getById(user, searchId)).thenReturn(new com.seapp.dto.LiteratureSearchResponse(
                searchId, project, "fixture", com.seapp.enums.SearchStatus.COMPLETED, 1,
                java.util.List.of(new com.seapp.dto.SearchResultItem(paper, null, 1, 42, null)), null, null));
        when(ai.streamPaperSummary(eq(project), any(), same(json), any())).thenAnswer(call -> {
            call.<java.util.function.Consumer<String>>getArgument(3).accept("Tóm tắt");
            call.<java.util.function.Consumer<String>>getArgument(3).accept(" tài liệu.");
            return "Tóm tắt tài liệu.";
        });

        var deltas = new java.util.ArrayList<String>();
        var report = service.preparePaperReport(user, project, requestId, "/papers", searchId);
        var saved = service.finishPaperReport(user, project, requestId, "/papers", "Đã thêm 1 bài.", report, deltas::add);
        assertThat(deltas).containsExactly("Tóm tắt", " tài liệu.");
        assertThat(saved.text()).contains("Tóm tắt tài liệu.", "| Bài báo | Năm | Trích dẫn |", "Evidence \\| title",
                "| 2025 | 42 | Test journal |", "https://example.org/source");
        assertThat(service.messages(user, project)).containsExactly(saved);
        var replay = service.preparePaperReport(user, project, requestId, "/papers", searchId);
        assertThat(service.finishPaperReport(user, project, requestId, "/papers", "reuse", replay, deltas::add)).isEqualTo(saved);
        verify(ai, times(1)).streamPaperSummary(eq(project), any(), same(json), any());
    }

    @Test void streamsResearchReportWithServerTableAndSavedTurn() throws Exception {
        when(ai.streamResearchReport(eq(project), any(), same(json), any())).thenAnswer(call -> {
            call.<java.util.function.Consumer<String>>getArgument(3).accept("Nhận xét trực tiếp.");
            return "Nhận xét trực tiếp.";
        });
        var mvc = org.springframework.test.web.servlet.setup.MockMvcBuilders.webAppContextSetup(web)
                .apply(org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity()).build();
        var token = jwt.generateToken(users.findById(user).orElseThrow());
        var response = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                .post("/api/projects/" + project + "/chat/report/stream")
                .header("Authorization", "Bearer " + token)
                .contentType("application/json").accept("text/event-stream")
                .content(json.writeValueAsString(java.util.Map.of("requestId", UUID.randomUUID(),
                        "text", "/compare", "section", "matrix", "executionNote", "Already analyzed"))))
                .andExpect(org.springframework.test.web.servlet.result.MockMvcResultMatchers.status().isOk())
                .andReturn().getResponse();
        var events = response.getContentAsString(java.nio.charset.StandardCharsets.UTF_8).lines()
                .filter(line -> line.startsWith("data: "))
                .map(line -> json.readTree(line.substring(6))).toList();
        assertThat(events).hasSize(2);
        assertThat(events.getFirst().path("delta").asText()).isEqualTo("Nhận xét trực tiếp.");
        assertThat(events.getLast().path("type").asText()).isEqualTo("done");
        assertThat(events.getLast().path("turn").path("text").asText())
                .isEqualTo(service.messages(user, project).getFirst().text())
                .contains("| Bài báo |", "Nhận xét trực tiếp.");
        verify(ai, never()).report(any(), any());
    }

    @Test void savesAutomaticPaperReportWithoutAUserMessageAndReplaysIt() {
        var searchId = UUID.randomUUID();
        when(literature.getById(user, searchId)).thenReturn(new com.seapp.dto.LiteratureSearchResponse(
                searchId, project, "sleep memory", com.seapp.enums.SearchStatus.COMPLETED,
                0, java.util.List.of(), null, null));
        when(ai.streamPaperSummary(eq(project), any(), same(json), any())).thenReturn("Chưa có bài phù hợp.");

        var prepared = service.preparePaperReport(user, project, searchId, "", searchId);
        var saved = service.finishAutomaticPaperReport(user, project, searchId, "sleep memory", 0, prepared, text -> {});
        assertThat(saved.userText()).isEmpty();
        assertThat(saved.text()).contains("Tự động tìm bài sau khi xác nhận hồ sơ", "sleep memory", "Chưa có bài phù hợp");
        em.clear();
        assertThat(service.messages(user, project)).containsExactly(saved);
        var replay = service.preparePaperReport(user, project, searchId, "", searchId);
        assertThat(service.finishAutomaticPaperReport(user, project, searchId, "sleep memory", 0, replay, text -> {})).isEqualTo(saved);
        verify(ai, times(1)).streamPaperSummary(eq(project), any(), same(json), any());
    }

    @Test void paperReportSnapshotsBaselineEvidenceWithoutRankedBibliographyRows() {
        var searchId = UUID.randomUUID();
        var requestId = UUID.randomUUID();
        var response = json.readValue("""
                {"id":"%s","projectId":"%s","query":"fixture","status":"COMPLETED","resultCount":0,
                 "results":[],"benchmarkBaselines":[{"benchmark":"DocVQA","task":"Document QA","results":[{
                 "paper_title":"Baseline paper","model":"Fixture-7B","metric":"ANLS","split":"test",
                 "protocol":"official test","score":"95.70","unit":"%%","source_url":"https://example.org/paper",
                 "page":12,"table":"Table 3","quote":"Fixture-7B | 95.70",
                 "protocol_source_urls":["https://example.org/protocol"]}]}]}
                """.formatted(searchId, project), com.seapp.dto.LiteratureSearchResponse.class);
        when(literature.getById(user, searchId)).thenReturn(response);
        when(ai.streamPaperSummary(eq(project), any(), same(json), any())).thenReturn("Tóm tắt tài liệu.");

        var prepared = service.preparePaperReport(user, project, requestId, "/papers", searchId);
        var saved = service.finishPaperReport(user, project, requestId, "/papers", "", prepared, ignored -> {});
        assertThat(saved.text()).contains("DocVQA", "Document QA", "Fixture-7B", "ANLS", "test", "95.70%",
                "Table 3", "tr. 12", "Baseline paper", "Fixture-7B \\| 95.70",
                "https://example.org/paper", "https://example.org/protocol");

        em.flush();
        em.clear();
        var replay = service.preparePaperReport(user, project, requestId, "/papers", searchId);
        assertThat(replay.existing()).isEqualTo(saved);
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void matrixReportUsesSelectedBaselineSnapshot(boolean found) {
        var baselines = found ? java.util.List.of(new BenchmarkBaseline("DocVQA", "Document QA", java.util.List.of(
                new BenchmarkBaseline.Measurement("Baseline paper", "Fixture-7B", "ANLS", "test", "official test",
                        "95.70", "%", "https://example.org/paper", null, "Table 3", "Fixture-7B 95.70", null))))
                : java.util.List.<BenchmarkBaseline>of();
        var legacy = new BenchmarkSota("DocVQA", "Document QA", "Earlier origin", null, "not_found", false,
                java.util.List.of(), java.util.List.of(), null, java.util.List.of());
        var search = searches.saveAndFlush(LiteratureSearch.builder().project(projects.getReferenceById(project))
                .queryText("DocVQA search").status(SearchStatus.COMPLETED).benchmarkSearch(true)
                .benchmarkBaselines(baselines).benchmarkSota(found ? null : java.util.List.of(legacy)).build());
        em.clear();

        var report = service.reply(user, project, UUID.randomUUID(), "/compare", "matrix", "", null, null,
                new WorkspaceReportService.BenchmarkSelection(search.getId(), "DocVQA"));
        assertThat(report.text()).contains("DocVQA").doesNotContain("Earlier origin", "kết quả dẫn đầu");
        if (found) assertThat(report.text()).contains("Fixture-7B", "95.70%", "https://example.org/paper");
        else assertThat(report.text()).contains("Chưa xác minh được kết quả baseline");
    }

    @Test void escapesSourceTextAndRejectsUnsafeSourceLinks() {
        assertThat(WorkspaceReportService.cell("a|b\n<script>[x](javascript:evil)"))
                .contains("a\\|b / &lt;script&gt;\\[x\\]");
        assertThat(WorkspaceReportService.cell(null)).isEqualTo("Chưa được báo cáo");
        assertThat(WorkspaceReportService.sourceUrl("javascript:alert(1)")).isNull();
        assertThat(WorkspaceReportService.sourceUrl("/relative/source")).isNull();
        assertThat(WorkspaceReportService.sourceUrl("https://name:secret@example.org/a")).isNull();
        assertThat(WorkspaceReportService.sourceUrl("https://doi.org/10.1/(x)")).isEqualTo("https://doi.org/10.1/%28x%29");
    }
}
