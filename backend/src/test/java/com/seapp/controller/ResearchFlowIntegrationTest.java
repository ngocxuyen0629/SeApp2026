package com.seapp.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.hamcrest.Matchers.hasSize;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.HttpClientErrorException;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.context.WebApplicationContext;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.seapp.ai.AiGapGeneration;
import com.seapp.ai.AiGapVerification;
import com.seapp.ai.AiPaperAnalysis;
import com.seapp.client.AiScholarClient;
import com.seapp.client.AiServiceClient;
import com.seapp.client.GapVerificationClient;
import com.seapp.entity.User;
import com.seapp.enums.AgentRunStatus;
import com.seapp.enums.UserRole;
import com.seapp.repository.AgentRunRepository;
import com.seapp.repository.AgentStepLogRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

/**
 * The whole research journey through the real security chain and database, with only the AI service mocked:
 * paper -> analysis -> gaps (M5) -> review -> directions -> selection, checking the journey stages advance.
 */
@SpringBootTest
@Transactional
class ResearchFlowIntegrationTest {

    @Autowired private WebApplicationContext context;
    @Autowired private UserRepository userRepository;
    @Autowired private PasswordEncoder passwordEncoder;
    @Autowired private JwtUtils jwtUtils;
    @Autowired private ObjectMapper json;
    @Autowired private AgentRunRepository runRepository;
    @Autowired private AgentStepLogRepository stepLogRepository;

    @MockitoBean private AiServiceClient ai;
    @MockitoBean private AiScholarClient scholar;
    @MockitoBean private GapVerificationClient verification;

    private MockMvc mvc;
    private String token;
    private String strangerToken;
    private String projectId;

    @BeforeEach
    void setUp() throws Exception {
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
        token = jwtUtils.generateToken(newUser("owner"));
        strangerToken = jwtUtils.generateToken(newUser("stranger"));
        projectId = created("/api/projects",
                "{\"title\":\"AI tutoring\",\"originalIdea\":\"Does AI tutoring improve retention?\"}");
    }

    private User newUser(String name) {
        return userRepository.save(User.builder().email(name + "-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret123")).displayName(name).role(UserRole.USER).build());
    }

    // ---- helpers -----------------------------------------------------------------------------

    private JsonNode body(MvcResult r) throws Exception {
        return json.readTree(r.getResponse().getContentAsString());
    }

    private String created(String url, String content) throws Exception {
        MvcResult r = mvc.perform(post(url).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content(content)).andExpect(status().isCreated()).andReturn();
        return body(r).at("/data/id").asText();
    }

    private String addPaper(String title) throws Exception {
        MvcResult r = mvc.perform(post("/api/projects/{p}/papers", projectId)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"title\":\"" + title + "\",\"abstractText\":\"Students used a tutor.\",\"publicationYear\":2024,"
                        + "\"sourceProvider\":\"openalex\",\"externalId\":\"W" + UUID.randomUUID() + "\"}"))
                .andExpect(status().isCreated()).andReturn();
        return body(r).at("/data/paper/id").asText();
    }

    private void select(String paperId) throws Exception {
        mvc.perform(patch("/api/projects/{p}/papers/{id}", projectId, paperId)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"relevanceStatus\":\"SELECTED\"}")).andExpect(status().isOk());
    }

    private void analyze(String paperId) throws Exception {
        AiPaperAnalysis.Field limitations = new AiPaperAnalysis.Field("Short follow-up", null,
                List.of(new AiPaperAnalysis.Quote("Follow-up lasted two weeks.", "Discussion", null, null)), 0.9);
        AiPaperAnalysis.Field method = new AiPaperAnalysis.Field("Quasi-experiment", null,
                List.of(new AiPaperAnalysis.Quote("We ran a quasi-experiment.", "Methods", null, null)), 0.9);
        when(ai.analyzePaper(any())).thenReturn(new AiPaperAnalysis.Response(
                Map.of("limitations", limitations, "methodology", method), 0.9, "ABSTRACT", null));
        mvc.perform(post("/api/projects/{p}/papers/{id}/analyze", projectId, paperId)
                .header("Authorization", "Bearer " + token)).andExpect(status().isOk());
    }

    private JsonNode journey() throws Exception {
        return body(mvc.perform(get("/api/projects/{p}/journey", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andReturn()).at("/data");
    }

    @Test
    void limitsComparisonToTenSelectedPapers() throws Exception {
        String first = addPaper("Selected paper 1");
        select(first);
        for (int i = 2; i <= 10; i++) {
            select(addPaper("Selected paper " + i));
        }
        select(first); // Repeating a selection does not claim another slot.
        String extra = addPaper("Unselected extra paper");
        mvc.perform(patch("/api/projects/{p}/papers/{id}", projectId, extra)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"relevanceStatus\":\"SELECTED\"}"))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.message").value("You can compare up to 10 papers. Remove one before adding another."));
        mvc.perform(patch("/api/projects/{p}/papers/{id}", projectId, first)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"relevanceStatus\":\"UNREVIEWED\"}")).andExpect(status().isOk());
        select(extra);
    }

    @Test
    void oversizedPaperAnalysisReturnsAnInputError() throws Exception {
        String paperId = addPaper("Oversized document");
        when(ai.analyzePaper(any())).thenThrow(new HttpClientErrorException(HttpStatus.CONTENT_TOO_LARGE));

        mvc.perform(post("/api/projects/{p}/papers/{id}/analyze", projectId, paperId)
                .header("Authorization", "Bearer " + token))
                .andExpect(status().is(413))
                .andExpect(jsonPath("$.errorCode").value("INVALID_REQUEST"))
                .andExpect(jsonPath("$.message").value("This document is too large to analyze."));
    }

    @Test
    void analyzedPdfCitationKeepsItsFileAndChecksProjectAccess() throws Exception {
        String paperId = addPaper("Citation provenance");
        String digest = "a".repeat(64);
        byte[] pdf = "%PDF- archived copy".getBytes(java.nio.charset.StandardCharsets.UTF_8);
        var method = new AiPaperAnalysis.Field("Quasi-experiment", null,
                List.of(new AiPaperAnalysis.Quote("We ran a quasi-experiment.", "PDF p. 4", null, null)), 0.9);
        when(ai.analyzePaper(any())).thenReturn(new AiPaperAnalysis.Response(
                Map.of("methodology", method), 0.9, "FULL_TEXT", digest));
        when(scholar.citationPdf(digest)).thenReturn(pdf);

        var analysis = body(mvc.perform(post("/api/projects/{p}/papers/{id}/analyze", projectId, paperId)
                .header("Authorization", "Bearer " + token)).andExpect(status().isOk()).andReturn());
        var evidence = analysis.at("/data/fields/methodology/evidence/0");
        String path = evidence.get("sourceUrl").asText();
        assertThat(path).isEqualTo("/projects/" + projectId + "/evidence/" + evidence.get("id").asText() + "/pdf");
        assertThat(evidence.get("location").asText()).isEqualTo("PDF p. 4");
        var downloaded = mvc.perform(get("/api" + path).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andReturn();
        assertThat(downloaded.getResponse().getContentAsByteArray()).isEqualTo(pdf);
        mvc.perform(get("/api" + path).header("Authorization", "Bearer " + strangerToken))
                .andExpect(status().isNotFound());
    }

    private String stageStatus(JsonNode journey, String stage) {
        for (JsonNode s : journey.get("stages")) {
            if (stage.equals(s.get("stage").asText())) {
                return s.get("status").asText();
            }
        }
        return null;
    }

    /** A realistic M5 answer that cites real evidence ids from the request, plus one invented id. */
    private void stubGaps() {
        when(ai.generateGaps(any())).thenAnswer(inv -> {
            AiGapGeneration.Request request = inv.getArgument(0);
            UUID real = request.papers().get(0).evidence().get(0).evidenceId();
            JsonNode brief = json.readTree("{\"schemaVersion\":1,\"claim\":\"Retention is untested beyond two weeks\"}");
            AiGapGeneration.Gap gap = new AiGapGeneration.Gap("No long-term retention data",
                    "Studies stop after two weeks.", "EVALUATION", "EXPLICIT_LIMITATION", "The author says follow-up was short.",
                    List.of("Single study"), brief,
                    List.of(new AiGapGeneration.EvidenceLink(real, "SUPPORTING", "Author limitation"),
                            new AiGapGeneration.EvidenceLink(real, "SUPPORTING", "duplicate link"),
                            new AiGapGeneration.EvidenceLink(UUID.randomUUID(), "SUPPORTING", "invented source")),
                    List.of(new AiGapGeneration.Question("Does retention last 6 months?", "Fills the gap")),
                    List.of(new AiGapGeneration.Direction("Six-month longitudinal study", "Extends follow-up", "Cohort", 0)));
            return new AiGapGeneration.Response("test-model", "p1", "g1", List.of("warn"), null,
                    List.of(new AiGapGeneration.TraceEntry(1, "generate", 1, "COMPLETED", null, null, 12L, null, null),
                            new AiGapGeneration.TraceEntry(2, "validate", 1, "COMPLETED", null, null, 3L, null, null)),
                    List.of(gap));
        });
    }

    // ---- tests -------------------------------------------------------------------------------

    @Test
    @DisplayName("Hành trình đầy đủ: paper -> phân tích -> gap -> review -> hướng nghiên cứu -> chọn")
    void fullJourney() throws Exception {
        // the user confirms the idea first; this unlocks literature discovery
        mvc.perform(post("/api/projects/{p}/journey/advance", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"stage\":\"IDEA_CLARIFICATION\",\"completionNote\":\"Idea is clear\"}"))
                .andExpect(status().isOk());
        assertThat(stageStatus(journey(), "LITERATURE_DISCOVERY")).isEqualTo("IN_PROGRESS");

        String paperId = addPaper("Tutoring study");
        select(paperId);
        assertThat(stageStatus(journey(), "LITERATURE_DISCOVERY")).isEqualTo("COMPLETED");
        assertThat(stageStatus(journey(), "PAPER_ANALYSIS")).isEqualTo("IN_PROGRESS");

        analyze(paperId);
        assertThat(stageStatus(journey(), "PAPER_ANALYSIS")).isEqualTo("COMPLETED");
        assertThat(stageStatus(journey(), "GAP_DISCOVERY")).isEqualTo("IN_PROGRESS");

        stubGaps();
        MvcResult generated = mvc.perform(post("/api/projects/{p}/gaps/generate", projectId)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON).content("{\"maxGaps\":3}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data", hasSize(1)))
                .andExpect(jsonPath("$.data[0].gapType").value("EVALUATION"))
                .andExpect(jsonPath("$.data[0].claimOrigin").value("EXPLICIT_LIMITATION"))
                .andExpect(jsonPath("$.data[0].verificationStatus").value("PROPOSED"))
                .andExpect(jsonPath("$.data[0].knownLimitations[0]").value("Single study"))
                .andExpect(jsonPath("$.data[0].verificationBrief.claim").value("Retention is untested beyond two weeks"))
                // the duplicate and the invented evidence id are dropped, only the real quote stays
                .andExpect(jsonPath("$.data[0].evidenceLinks", hasSize(1)))
                .andExpect(jsonPath("$.data[0].evidenceLinks[0].relation").value("SUPPORTING"))
                .andExpect(jsonPath("$.data[0].questions", hasSize(1)))
                .andExpect(jsonPath("$.data[0].directions", hasSize(1)))
                .andReturn();
        String gapId = body(generated).at("/data/0/id").asText();
        assertThat(stageStatus(journey(), "GAP_DISCOVERY")).isEqualTo("COMPLETED");
        assertThat(stageStatus(journey(), "GAP_VERIFICATION")).isEqualTo("IN_PROGRESS");

        // the engine received a snapshot built from the stored analysis
        org.mockito.ArgumentCaptor<AiGapGeneration.Request> captor = org.mockito.ArgumentCaptor.forClass(AiGapGeneration.Request.class);
        org.mockito.Mockito.verify(ai).generateGaps(captor.capture());
        AiGapGeneration.Request sent = captor.getValue();
        assertThat(sent.maxGaps()).isEqualTo(3);
        assertThat(sent.context().originalIdea()).isEqualTo("Does AI tutoring improve retention?");
        assertThat(sent.context().profileMissing()).isTrue();
        assertThat(sent.papers()).hasSize(1);
        assertThat(sent.papers().get(0).paperId().toString()).isEqualTo(paperId);
        assertThat(sent.papers().get(0).evidence()).extracting(AiGapGeneration.SourceEvidence::field)
                .containsExactlyInAnyOrder("limitations", "methodology");

        // the run and its trace are part of the project history
        var runs = runRepository.findByProjectId(UUID.fromString(projectId));
        assertThat(runs).hasSize(1);
        assertThat(runs.get(0).getStatus()).isEqualTo(AgentRunStatus.COMPLETED);
        assertThat(runs.get(0).getId()).isEqualTo(sent.runId());
        assertThat(stepLogRepository.findByAgentRunIdOrderByStepOrderAsc(runs.get(0).getId())).hasSize(2);
        mvc.perform(get("/api/projects/{p}/agent-runs", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.content", hasSize(1)));

        mvc.perform(get("/api/projects/{p}/gaps", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data", hasSize(1)));

        // the gap's evidence link is visible through the evidence API as well
        mvc.perform(get("/api/projects/{p}/gaps/{g}/evidence", projectId, gapId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data", hasSize(1)));

        mvc.perform(patch("/api/projects/{p}/gaps/{g}/review", projectId, gapId)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"verificationStatus\":\"EVIDENCE_SUPPORTED\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.verificationStatus").value("EVIDENCE_SUPPORTED"))
                .andExpect(jsonPath("$.data.reviewedAt").isNotEmpty());
        assertThat(stageStatus(journey(), "GAP_VERIFICATION")).isEqualTo("COMPLETED");
        assertThat(stageStatus(journey(), "DIRECTION_SELECTION")).isEqualTo("IN_PROGRESS");

        MvcResult directions = mvc.perform(get("/api/projects/{p}/directions", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data", hasSize(1)))
                .andExpect(jsonPath("$.data[0].title").value("Six-month longitudinal study"))
                .andExpect(jsonPath("$.data[0].selectionStatus").value("PROPOSED"))
                .andExpect(jsonPath("$.data[0].problemStatement").value("Does retention last 6 months?"))
                .andReturn();
        String directionId = body(directions).at("/data/0/id").asText();

        mvc.perform(patch("/api/projects/{p}/directions/{d}/select", projectId, directionId)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"selectionStatus\":\"SELECTED\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.selectionStatus").value("SELECTED"));
        assertThat(stageStatus(journey(), "DIRECTION_SELECTION")).isEqualTo("COMPLETED");
        assertThat(journey().get("overallProgressPercentage").asInt()).isGreaterThan(50);
    }

    @Test
    void verifiedDirectionKeepsItsScoresAndSelectionWhenListedAgain() throws Exception {
        analyze(addPaper("Tutoring study"));
        stubGaps();
        var generated = mvc.perform(post("/api/projects/{p}/gaps/generate", projectId)
                .header("Authorization", "Bearer " + token)).andExpect(status().isOk()).andReturn();
        String gapId = body(generated).at("/data/0/id").asText();
        var novelty = new AiGapVerification.Assessment(4, "New population");
        var feasibility = new AiGapVerification.Assessment(3, "Recruitment");
        var impact = new AiGapVerification.Assessment(5, "Long-term outcomes");
        var direction = new AiGapVerification.Direction("Longer follow-up", "Does retention last six months?",
                "Extends follow-up", "Cohort", List.of("Follow-up data"), "Long-term estimate",
                List.of("Dropout"), novelty, feasibility, impact);
        when(verification.verifyGap(any(), any(UUID.class))).thenReturn(new AiGapVerification.Response(
                List.of(), List.of(), "EVIDENCE_SUPPORTED", "Checked follow-up", List.of(), false,
                novelty, feasibility, impact, List.of(direction), 1, "COMPLETED"));
        var verified = mvc.perform(post("/api/projects/{p}/gaps/{g}/verification", projectId, gapId)
                .header("Authorization", "Bearer " + token)).andExpect(status().isOk()).andReturn();
        String directionId = body(verified).at("/data/directions/0/id").asText();
        mvc.perform(patch("/api/projects/{p}/directions/{d}/select", projectId, directionId)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"selectionStatus\":\"SELECTED\"}")).andExpect(status().isOk());

        mvc.perform(get("/api/projects/{p}/directions", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].id").value(directionId))
                .andExpect(jsonPath("$.data[0].selectionStatus").value("SELECTED"))
                .andExpect(jsonPath("$.data[0].details.novelty").value(4))
                .andExpect(jsonPath("$.data[0].details.noveltyRationale").value("New population"))
                .andExpect(jsonPath("$.data[0].details.feasibility").value(3))
                .andExpect(jsonPath("$.data[0].details.impact").value(5))
                .andExpect(jsonPath("$.data[0].details.researchQuestion").value("Does retention last six months?"))
                .andExpect(jsonPath("$.data[0].details.resources[0]").value("Follow-up data"));
    }

    @Test
    @DisplayName("Chọn hướng khác thì hướng đã chọn trước đó chuyển thành ALTERNATIVE")
    void selectingAnotherDirectionDemotesThePreviousOne() throws Exception {
        String paperId = addPaper("Tutoring study");
        analyze(paperId);
        stubGaps();
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());

        MvcResult list = mvc.perform(get("/api/projects/{p}/directions", projectId).header("Authorization", "Bearer " + token))
                .andExpect(jsonPath("$.data", hasSize(2))).andReturn();
        String first = body(list).at("/data/0/id").asText();
        String second = body(list).at("/data/1/id").asText();
        for (String id : new String[] { first, second }) {
            mvc.perform(patch("/api/projects/{p}/directions/{d}/select", projectId, id)
                    .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                    .content("{\"selectionStatus\":\"SELECTED\"}")).andExpect(status().isOk());
        }
        MvcResult after = mvc.perform(get("/api/projects/{p}/directions", projectId).header("Authorization", "Bearer " + token))
                .andReturn();
        long selected = 0;
        for (JsonNode d : body(after).at("/data")) {
            if ("SELECTED".equals(d.get("selectionStatus").asText())) {
                selected++;
                assertThat(d.get("id").asText()).isEqualTo(second);
            } else {
                assertThat(d.get("selectionStatus").asText()).isEqualTo("ALTERNATIVE");
            }
        }
        assertThat(selected).isEqualTo(1);
    }

    @Test
    @DisplayName("Chưa phân tích bài báo nào thì tạo gap trả 400 và không gọi AI")
    void generateWithoutAnalysisIsRejected() throws Exception {
        addPaper("Not analysed");
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.errorCode").value("INVALID_REQUEST"));
        org.mockito.Mockito.verifyNoInteractions(ai);
        assertThat(runRepository.findByProjectId(UUID.fromString(projectId))).isEmpty();
    }

    @Test
    @DisplayName("Bài báo bị loại (REJECTED) không được đưa vào snapshot gửi cho AI")
    void rejectedPapersAreNotSent() throws Exception {
        String kept = addPaper("Kept");
        String dropped = addPaper("Dropped");
        analyze(kept);
        analyze(dropped);
        mvc.perform(patch("/api/projects/{p}/papers/{id}", projectId, dropped).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"relevanceStatus\":\"REJECTED\"}")).andExpect(status().isOk());
        stubGaps();
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        org.mockito.ArgumentCaptor<AiGapGeneration.Request> captor = org.mockito.ArgumentCaptor.forClass(AiGapGeneration.Request.class);
        org.mockito.Mockito.verify(ai).generateGaps(captor.capture());
        assertThat(captor.getValue().papers()).extracting(p -> p.paperId().toString()).containsExactly(kept);
    }

    @Test
    @DisplayName("AI trả lỗi có mã thì map đúng HTTP status và lưu run FAILED kèm trace")
    void engineFailureIsMappedAndRecorded() throws Exception {
        analyze(addPaper("Tutoring study"));
        String failure = "{\"runId\":\"x\",\"errorCode\":\"GAP_ENGINE_BUSY\",\"message\":\"busy\",\"graphVersion\":\"g\","
                + "\"workflowTrace\":[{\"order\":1,\"node\":\"generate\",\"attempt\":1,\"status\":\"FAILED\",\"durationMs\":5,\"errorCode\":\"X\"}]}";
        when(ai.generateGaps(any())).thenThrow(new HttpServerErrorException(HttpStatus.SERVICE_UNAVAILABLE, "busy",
                failure.getBytes(), java.nio.charset.StandardCharsets.UTF_8));

        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isServiceUnavailable());

        var run = runRepository.findByProjectId(UUID.fromString(projectId)).get(0);
        assertThat(run.getStatus()).isEqualTo(AgentRunStatus.FAILED);
        assertThat(run.getErrorSummary()).contains("GAP_ENGINE_BUSY");
        assertThat(stepLogRepository.findByAgentRunIdOrderByStepOrderAsc(run.getId())).hasSize(1);
        mvc.perform(get("/api/projects/{p}/gaps", projectId).header("Authorization", "Bearer " + token))
                .andExpect(jsonPath("$.data", hasSize(0)));
    }

    @Test
    @DisplayName("Timeout của engine trả 504, lỗi không có envelope trả 502")
    void timeoutAndUnknownErrors() throws Exception {
        analyze(addPaper("Tutoring study"));
        when(ai.generateGaps(any())).thenThrow(new HttpServerErrorException(HttpStatus.GATEWAY_TIMEOUT, "t",
                "{\"errorCode\":\"GAP_AI_TIMEOUT\",\"message\":\"slow\"}".getBytes(), java.nio.charset.StandardCharsets.UTF_8));
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isGatewayTimeout());

        org.mockito.Mockito.doThrow(new HttpServerErrorException(HttpStatus.BAD_GATEWAY, "x",
                "<html>proxy</html>".getBytes(), java.nio.charset.StandardCharsets.UTF_8)).when(ai).generateGaps(any());
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isBadGateway());
    }

    @Test
    @DisplayName("Người lạ không đọc/tạo/duyệt gap của dự án khác (404) và thiếu token là 401")
    void projectIsolation() throws Exception {
        analyze(addPaper("Tutoring study"));
        stubGaps();
        String gapId = body(mvc.perform(post("/api/projects/{p}/gaps/generate", projectId)
                .header("Authorization", "Bearer " + token)).andReturn()).at("/data/0/id").asText();

        mvc.perform(get("/api/projects/{p}/gaps", projectId)).andExpect(status().isUnauthorized());
        mvc.perform(get("/api/projects/{p}/gaps", projectId).header("Authorization", "Bearer " + strangerToken))
                .andExpect(status().isNotFound());
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + strangerToken))
                .andExpect(status().isNotFound());
        mvc.perform(patch("/api/projects/{p}/gaps/{g}/review", projectId, gapId)
                .header("Authorization", "Bearer " + strangerToken).contentType(MediaType.APPLICATION_JSON)
                .content("{\"verificationStatus\":\"UNSUPPORTED\"}")).andExpect(status().isNotFound());
        mvc.perform(get("/api/projects/{p}/directions", projectId).header("Authorization", "Bearer " + strangerToken))
                .andExpect(status().isNotFound());
        // a gap id from another project is not found even for the owner
        String otherProject = created("/api/projects", "{\"title\":\"Other\",\"originalIdea\":\"Another idea\"}");
        mvc.perform(patch("/api/projects/{p}/gaps/{g}/review", otherProject, gapId)
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"verificationStatus\":\"UNSUPPORTED\"}")).andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("Validate đầu vào: maxGaps ngoài 1-10 và verdict thiếu đều bị từ chối")
    void validation() throws Exception {
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"maxGaps\":11}")).andExpect(status().isBadRequest());
        mvc.perform(post("/api/projects/{p}/gaps/generate", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"maxGaps\":0}")).andExpect(status().isBadRequest());
        mvc.perform(patch("/api/projects/{p}/gaps/{g}/review", projectId, UUID.randomUUID())
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest());
        mvc.perform(patch("/api/projects/{p}/gaps/{g}/review", projectId, UUID.randomUUID())
                .header("Authorization", "Bearer " + token).contentType(MediaType.APPLICATION_JSON)
                .content("{\"verificationStatus\":\"UNSUPPORTED\"}")).andExpect(status().isNotFound());
    }
}
