package com.seapp.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClientException;
import com.seapp.client.ClarificationClient;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.entity.Paper;
import com.seapp.entity.PaperAnalysis;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.Evidence;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchDirection;
import com.seapp.enums.ExtractionStatus;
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

    @Test void checksOwnershipBeforeReadingHistoryOrSendingContext() {
        var stranger = UUID.randomUUID();
        assertThatThrownBy(() -> service.messages(stranger, project)).isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> service.reply(stranger, project, UUID.randomUUID(), "x", "gaps", "")).isInstanceOf(ResourceNotFoundException.class);
        verifyNoInteractions(ai);
    }

    @Test void savesTheRealTableWithAnExplicitWarningWhenTheWriterFails() {
        when(ai.report(eq(project), any())).thenThrow(new RestClientException("private provider detail"));
        var response = service.reply(user, project, UUID.randomUUID(), "/directions", "directions", "No directions");
        assertThat(response.text()).contains("Chưa tạo được phần nhận xét AI", "| Hướng nghiên cứu |").doesNotContain("private provider");
        assertThat(service.messages(user, project)).containsExactly(response);
    }

    @Test void keepsOriginalCellsAndSourceQuotesAfterUnderlyingDataChanges() {
        var p = projects.findById(project).orElseThrow();
        var paper = paperRows.save(Paper.builder().title("A | paper").authors("[]").abstractText("Synthetic abstract").doi("10.test/example").build());
        links.save(ProjectPaper.builder().project(p).paper(paper).relevanceStatus(RelevanceStatus.SELECTED).build());
        var analysis = analyses.save(PaperAnalysis.builder().project(p).paper(paper).methodology("RCT").researchObjective("Objective beyond the short table")
                .mainFindings("Original result").extractionStatus(ExtractionStatus.COMPLETED).build());
        var quote = evidence.save(Evidence.builder().project(p).paper(paper).paperAnalysis(analysis).evidenceText("Original quote")
                .sourceLocation("{\"field\":\"methodology\",\"location\":\"Methods p.2\"}").build());
        var response = service.reply(user, project, UUID.randomUUID(), "/compare methods", "matrix", "Already analyzed");
        assertThat(response.text()).contains("A \\| paper", "RCT", "Original result", quote.getId().toString(), "Original quote", "Methods p.2", "abstract\\_only");
        analysis.setMainFindings("Changed result"); analyses.saveAndFlush(analysis);
        quote.setEvidenceText("Changed quote"); evidence.saveAndFlush(quote);
        em.clear();
        var saved = service.messages(user, project).getFirst();
        assertThat(saved.text()).isEqualTo(response.text()).doesNotContain("Changed result", "Changed quote");
        verify(ai).report(eq(project), argThat(body -> body.path("question").asText().equals("/compare methods")
                && body.path("snapshot").asText().contains("Original quote")
                && body.path("context").asText().contains("Objective beyond the short table")));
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
                java.util.List.of(new com.seapp.dto.SearchResultItem(paper, null, 1, 42)), null, null));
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

    @Test void escapesSourceTextAndRejectsUnsafeSourceLinks() {
        assertThat(WorkspaceReportService.cell("a|b\n<script>[x](javascript:evil)"))
                .contains("a\\|b / &lt;script&gt;\\[x\\]");
        assertThat(WorkspaceReportService.cell(null)).isEqualTo("Chưa được báo cáo");
        assertThat(WorkspaceReportService.sourceUrl("javascript:alert(1)")).isNull();
        assertThat(WorkspaceReportService.sourceUrl("https://name:secret@example.org/a")).isNull();
        assertThat(WorkspaceReportService.sourceUrl("https://doi.org/10.1/(x)")).isEqualTo("https://doi.org/10.1/%28x%29");
    }
}
