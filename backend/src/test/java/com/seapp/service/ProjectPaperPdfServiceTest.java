package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.content;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.net.InetSocketAddress;
import java.net.SocketTimeoutException;
import java.net.ConnectException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.sql.Timestamp;
import java.time.temporal.ChronoUnit;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.atomic.AtomicInteger;

import com.seapp.ai.AiPaperAnalysis;
import com.seapp.client.AiScholarClient;
import com.seapp.client.AiServiceClient;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.ResultActions;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;
import org.springframework.web.client.ResourceAccessException;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest
@TestPropertySource(properties = {
        "spring.datasource.url=jdbc:h2:mem:paper-pdf;MODE=PostgreSQL;DB_CLOSE_DELAY=-1",
        "seapp.ai.service-key=pdf-test-key"
})
class ProjectPaperPdfServiceTest {
    private static final String PAPERS = "/api/projects/{projectId}/papers";
    private static final String PDF = PAPERS + "/pdf";
    private static final String SUGGESTIONS = PDF + "/benchmark-suggestions";
    private static final AtomicInteger aiRequests = new AtomicInteger();
    private static final AtomicInteger timeoutAttempts = new AtomicInteger();
    private static final HttpServer AI = startAi();

    @Autowired WebApplicationContext context;
    @Autowired UserRepository users;
    @Autowired ResearchProjectRepository projects;
    @Autowired JwtUtils jwt;
    @Autowired ObjectMapper json;
    @Autowired JdbcTemplate jdbc;
    @MockitoBean AiServiceClient aiClient;
    @MockitoSpyBean AiScholarClient scholar;

    private MockMvc mvc;
    private User owner;
    private String authorization;

    @DynamicPropertySource
    static void aiBaseUrl(DynamicPropertyRegistry registry) {
        registry.add("seapp.ai.base-url", () -> "http://127.0.0.1:" + AI.getAddress().getPort());
    }

    @AfterAll
    static void stopAi() {
        AI.stop(0);
    }

    @BeforeEach
    void setup() {
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
        owner = users.save(User.builder().email(UUID.randomUUID() + "@example.test")
                .password("unused").displayName("Test owner").role(UserRole.USER).build());
        authorization = "Bearer " + jwt.generateToken(owner);
    }

    @Test
    void concurrentConfirmationReusesPaperAndScopesPdfAndFullTextToProject() throws Exception {
        UUID first = createProject();
        UUID second = createProject();
        String existing = addPaper(first, """
                {"title":"Known Paper","doi":"10.1234/Fixture","sourceUrl":"https://example.test/paper"}
                """);
        int requestsBeforeInspect = aiRequests.get();
        JsonNode pending = inspect(first, "version one", "GSM8K");
        String uploadId = pending.get("uploadId").asText();
        assertThat(pending.get("matchedPaperId").asText()).isEqualTo(existing);
        assertThat(pending.get("paperId").isNull()).isTrue();
        assertThat(pending.get("evidence").get("benchmark").asText()).isEqualTo("GSM8K");
        assertThat(inspect(first, "version one", " gsm-8K ").get("uploadId").asText()).isEqualTo(uploadId);
        assertThat(aiRequests.get()).isEqualTo(requestsBeforeInspect + 1);

        mvc.perform(get(PDF, first).param("benchmark", "gsm8k").header("Authorization", authorization))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].uploadId").value(uploadId));
        mvc.perform(get(PDF, first).param("benchmark", "MATH").header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data").isEmpty());
        mvc.perform(get(PDF + "/{uploadId}/file", second, uploadId).header("Authorization", authorization))
                .andExpect(status().isNotFound());
        mvc.perform(post(PDF + "/{uploadId}/confirm", second, uploadId).header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isNotFound());

        var confirmA = CompletableFuture.supplyAsync(() -> confirm(first, uploadId));
        var confirmB = CompletableFuture.supplyAsync(() -> confirm(first, uploadId));
        assertThat(confirmA.get()).isEqualTo(existing);
        assertThat(confirmB.get()).isEqualTo(existing);
        assertThat(confirm(second, inspect(second, "version two", "GSM8K").get("uploadId").asText(),
                "{\"title\":\"Known Paper\"}"))
                .isEqualTo(existing);
        mvc.perform(get(PDF + "/{uploadId}/file", first, uploadId).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(content().contentType(MediaType.APPLICATION_PDF))
                .andExpect(content().bytes(pdf("version one")));

        String arxivPaper = addPaper(first, """
                {"title":"Preprint","sourceProvider":"arxiv","externalId":"2410.00001"}
                """);
        JsonNode newer = inspect(first, "version three", "GSM8K");
        assertThat(confirm(first, newer.get("uploadId").asText())).isEqualTo(existing);
        JsonNode arxiv = inspect(first, "arxiv fixture", "GSM8K");
        assertThat(arxiv.get("matchedPaperId").asText()).isEqualTo(arxivPaper);

        when(aiClient.analyzePaper(any())).thenAnswer(invocation -> {
            AiPaperAnalysis.Request request = invocation.getArgument(0);
            String value = request.fullText() != null ? request.fullText() : request.sourceUrl();
            return new AiPaperAnalysis.Response(Map.of("main_findings",
                    new AiPaperAnalysis.Field(value, null, null, 1.0)), 1.0, request.scope());
        });
        analyze(first, existing).andExpect(jsonPath("$.data.fields.main_findings.value").value("version three"));
        analyze(second, existing).andExpect(jsonPath("$.data.fields.main_findings.value").value("version two"));
        String publicPaper = addPaper(first, """
                {"title":"Public paper","sourceUrl":"https://example.test/public-paper"}
                """);
        analyze(first, publicPaper)
                .andExpect(jsonPath("$.data.fields.main_findings.value").value("https://example.test/public-paper"));

        mvc.perform(delete(PAPERS + "/{paperId}", first, existing).header("Authorization", authorization))
                .andExpect(status().isNoContent());
        mvc.perform(get(PDF, first).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data[?(@.paperId == '%s')]", existing).isEmpty());
        JsonNode removed = inspect(first, "version one", "GSM8K");
        assertThat(removed.get("paperId").isNull()).isTrue();
        assertThat(removed.get("uploadId").asText()).isEqualTo(uploadId);
        assertThat(removed.get("matchedPaperId").asText()).isEqualTo(existing);
        assertThat(confirm(first, uploadId)).isEqualTo(existing);
    }

    @Test
    void concurrentConfirmationOfNewPaperNeedsTitleAndCreatesOneLink() throws Exception {
        UUID project = createProject();
        String uploadId = inspect(project, "new paper", "GSM8K").get("uploadId").asText();
        mvc.perform(post(PDF + "/{uploadId}/confirm", project, uploadId).header("Authorization", authorization)
                        .contentType(MediaType.APPLICATION_JSON).content("{}"))
                .andExpect(status().isBadRequest());
        var confirmA = CompletableFuture.supplyAsync(() -> confirm(project, uploadId, "{\"title\":\"Approved title\"}"));
        var confirmB = CompletableFuture.supplyAsync(() -> confirm(project, uploadId, "{\"title\":\"Approved title\"}"));
        assertThat(confirmA.get()).isEqualTo(confirmB.get());
        mvc.perform(get(PAPERS, project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].paper.title").value("Approved title"));
    }

    @Test
    void freeformBenchmarksKeepDistinctPunctuation() throws Exception {
        UUID project = createProject();
        var hyphenated = inspect(project, "new paper", "A-B");
        var compact = inspect(project, "new paper", "AB");
        assertThat(hyphenated.get("uploadId").asText()).isNotEqualTo(compact.get("uploadId").asText());
        mvc.perform(get(PDF, project).param("benchmark", "a-b").header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.length()").value(1))
                .andExpect(jsonPath("$.data[0].evidence.benchmark").value("A-B"));
    }

    @Test
    void invalidBenchmarkLengthIsRejectedBeforeAi() throws Exception {
        UUID project = createProject();
        int priorRequests = aiRequests.get();
        for (String benchmark : new String[] {" ", " A ", "V".repeat(101)}) {
            mvc.perform(multipart(PDF + "/inspect", project)
                            .file(new MockMultipartFile("file", "fixture.pdf", "application/pdf", pdf("new paper")))
                            .param("benchmark", benchmark).header("Authorization", authorization))
                    .andExpect(status().isBadRequest());
        }
        assertThat(aiRequests.get()).isEqualTo(priorRequests);
    }

    @Test
    void stalePendingUploadsExpireAndCanBeInspectedAgain() throws Exception {
        UUID project = createProject();
        String uploadId = inspect(project, "new paper", "GSM8K").get("uploadId").asText();
        jdbc.update("update project_paper_pdfs set created_at = ? where id = ?",
                Timestamp.from(Instant.now().minus(25, ChronoUnit.HOURS)), UUID.fromString(uploadId));
        mvc.perform(get(PDF, project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data").isEmpty());
        mvc.perform(get(PDF + "/{uploadId}/file", project, uploadId).header("Authorization", authorization))
                .andExpect(status().isNotFound());
        assertThat(inspect(project, "new paper", "GSM8K").get("uploadId").asText()).isNotEqualTo(uploadId);
    }

    @Test
    void timeoutWithoutAnyReadingCanBeRetriedWithoutSavingAnInspection() throws Exception {
        UUID project = createProject();
        mvc.perform(multipart(PDF + "/inspect", project)
                        .file(new MockMultipartFile("file", "fixture.pdf", "application/pdf", pdf("timeout once")))
                        .param("benchmark", "GSM8K").header("Authorization", authorization))
                .andExpect(status().isGatewayTimeout());
        mvc.perform(get(PDF, project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data").isEmpty());
        assertThat(inspect(project, "timeout once", "GSM8K").get("readStatus").asText()).isEqualTo("readable");
    }

    @Test
    void timeoutFromAiTransportIsReportedAsGatewayTimeout() throws Exception {
        UUID project = createProject();
        doThrow(new ResourceAccessException("read timed out", new SocketTimeoutException()))
                .doThrow(new ResourceAccessException("connection refused", new ConnectException()))
                .when(scholar).benchmarkUpload(eq("GSM8K"), any(byte[].class));
        var upload = new MockMultipartFile("file", "fixture.pdf", "application/pdf", pdf("version one"));
        mvc.perform(multipart(PDF + "/inspect", project).file(upload)
                        .param("benchmark", "GSM8K").header("Authorization", authorization))
                .andExpect(status().isGatewayTimeout());
        mvc.perform(multipart(PDF + "/inspect", project).file(upload)
                        .param("benchmark", "GSM8K").header("Authorization", authorization))
                .andExpect(status().isBadGateway());
    }

    @Test
    void suggestionsPassTheOriginalPdfToAiWithoutStoringAnUpload() throws Exception {
        UUID project = createProject();
        suggest(project, pdf("benchmark suggestion fixture"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].benchmark").value("GSM8K"))
                .andExpect(jsonPath("$.data[0].page").value(3))
                .andExpect(jsonPath("$.data[1].benchmark").value("MATH"))
                .andExpect(jsonPath("$.data[1].page").value(5));
        mvc.perform(get(PDF, project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data").isEmpty());
        mvc.perform(get(PAPERS, project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data").isEmpty());
    }

    @Test
    void suggestionsReportInvalidUnreadableOversizeAndTimedOutPdfs() throws Exception {
        UUID project = createProject();
        suggest(project, new byte[] {1}).andExpect(status().isBadRequest());
        suggest(project, new byte[20 * 1024 * 1024 + 1]).andExpect(status().isPayloadTooLarge());
        suggest(project, pdf("unreadable suggestions")).andExpect(status().isUnprocessableEntity());
        suggest(project, pdf("oversize suggestions")).andExpect(status().isPayloadTooLarge());
        suggest(project, pdf("timed out suggestions")).andExpect(status().isGatewayTimeout());
        suggest(project, pdf("empty suggestions")).andExpect(status().isOk())
                .andExpect(jsonPath("$.data").isEmpty());
    }

    private ResultActions suggest(UUID project, byte[] bytes) throws Exception {
        return mvc.perform(multipart(SUGGESTIONS, project)
                .file(new MockMultipartFile("file", "fixture.pdf", "application/pdf", bytes))
                .header("Authorization", authorization));
    }

    @Test
    void newerPdfMakesAnalysisStaleUntilM4ReadsTheNewVersion() throws Exception {
        UUID project = createProject();
        String paper = addPaper(project, """
                {"title":"Analysis fixture","doi":"10.1234/analysis-source"}
                """);
        when(aiClient.analyzePaper(any())).thenAnswer(invocation -> {
            AiPaperAnalysis.Request request = invocation.getArgument(0);
            String finding = request.fullText() == null ? request.title() : request.fullText();
            return new AiPaperAnalysis.Response(Map.of("main_findings",
                    new AiPaperAnalysis.Field(finding, null, null, 1.0)), 1.0, request.scope());
        });
        analyze(project, paper).andExpect(jsonPath("$.data.version").value(1));
        confirm(project, inspect(project, "analysis revision one", "GSM8K").get("uploadId").asText());
        assertStaleAnalysisHidden(project, paper);
        analyze(project, paper).andExpect(jsonPath("$.data.version").value(2))
                .andExpect(jsonPath("$.data.fields.main_findings.value").value("analysis revision one"));
        mvc.perform(get(PAPERS, project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data[0].analysis.version").value(2));

        confirm(project, inspect(project, "analysis revision two", "GSM8K").get("uploadId").asText());
        assertStaleAnalysisHidden(project, paper);
        analyze(project, paper).andExpect(jsonPath("$.data.version").value(3))
                .andExpect(jsonPath("$.data.fields.main_findings.value").value("analysis revision two"));

        confirm(project, inspect(project, "analysis revision unreadable", "GSM8K").get("uploadId").asText());
        mvc.perform(get(PAPERS, project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data[0].analysis.version").value(3));
        analyze(project, paper).andExpect(jsonPath("$.data.version").value(4))
                .andExpect(jsonPath("$.data.fields.main_findings.value").value("analysis revision two"));
        assertThat(jdbc.queryForObject("select count(*) from paper_analyses where project_id = ? and paper_id = ?",
                Integer.class, project, UUID.fromString(paper))).isEqualTo(4);
    }

    private void assertStaleAnalysisHidden(UUID project, String paper) throws Exception {
        mvc.perform(get(PAPERS, project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data[0].analysis").doesNotExist());
        mvc.perform(get(PAPERS + "/{paperId}", project, paper).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.analysis").doesNotExist());
        mvc.perform(get("/api/projects/{projectId}/matrix", project).header("Authorization", authorization))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.rows[0].analyzed").value(false));
    }

    private UUID createProject() {
        return projects.save(ResearchProject.builder().user(owner).title("Fixture project")
                .originalIdea("Fixture").build()).getId();
    }

    private String addPaper(UUID project, String body) throws Exception {
        return data(mvc.perform(post(PAPERS, project).header("Authorization", authorization)
                .contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isCreated()))
                .get("paper").get("id").asText();
    }

    private JsonNode inspect(UUID project, String version, String benchmark) throws Exception {
        return data(mvc.perform(multipart(PDF + "/inspect", project)
                        .file(new MockMultipartFile("file", "fixture.pdf", "application/pdf", pdf(version)))
                        .param("benchmark", benchmark).header("Authorization", authorization))
                .andExpect(status().isOk()));
    }

    private String confirm(UUID project, String uploadId) {
        return confirm(project, uploadId, "{}");
    }

    private String confirm(UUID project, String uploadId, String request) {
        try {
            return data(mvc.perform(post(PDF + "/{uploadId}/confirm", project, uploadId)
                    .header("Authorization", authorization).contentType(MediaType.APPLICATION_JSON).content(request))
                    .andExpect(status().isOk())).get("paperId").asText();
        } catch (Exception exception) {
            throw new IllegalStateException(exception);
        }
    }

    private ResultActions analyze(UUID project, String paperId) throws Exception {
        return mvc.perform(post(PAPERS + "/{paperId}/analyze", project, paperId)
                .header("Authorization", authorization)).andExpect(status().isOk());
    }

    private JsonNode data(ResultActions actions) throws Exception {
        return json.readTree(actions.andReturn().getResponse().getContentAsByteArray()).get("data");
    }

    private static byte[] pdf(String version) {
        return ("%PDF-1.7\n" + version).getBytes(StandardCharsets.UTF_8);
    }

    private static HttpServer startAi() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/api/v1/papers/benchmark-upload", exchange -> {
                try (exchange) {
                    String pdf = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                    if (!"POST".equals(exchange.getRequestMethod()) || !pdf.startsWith("%PDF-1.7\n")
                            || !exchange.getRequestURI().getRawQuery().startsWith("benchmark=")
                            || !"application/pdf".equals(exchange.getRequestHeaders().getFirst("Content-Type"))
                            || !"pdf-test-key".equals(exchange.getRequestHeaders().getFirst("X-Service-Key"))) {
                        exchange.sendResponseHeaders(400, -1);
                        return;
                    }
                    aiRequests.incrementAndGet();
                    String version = pdf.substring("%PDF-1.7\n".length());
                    String benchmark = exchange.getRequestURI().getQuery().substring("benchmark=".length());
                    boolean timedOut = "timeout once".equals(version) && timeoutAttempts.getAndIncrement() == 0;
                    boolean unreadable = "analysis revision unreadable".equals(version);
                    String metadata = switch (version) {
                        case "arxiv fixture" -> "\"arxiv_id\":\"2410.00001v2\"";
                        case "new paper" -> "\"doi\":null";
                        case "analysis revision one", "analysis revision two", "analysis revision unreadable" ->
                            "\"doi\":\"10.1234/analysis-source\"";
                        default -> "\"doi\":\"10.1234/fixture\"";
                    };
                    byte[] response = """
                            {"metadata":{"title":"Suggested title",%s},"full_text":"%s","read_status":"%s",
                             "evidence":{"benchmark":"%s","task":"","status":"not_found","partial":false,
                                         "windows":[],"results":[],"visual_observations":[]},
                             "review_reasons":[]}
                            """.formatted(metadata, timedOut || unreadable ? "" : version,
                                    timedOut ? "timeout" : unreadable ? "unreadable" : "readable", benchmark)
                            .getBytes(StandardCharsets.UTF_8);
                    exchange.getResponseHeaders().set("Content-Type", "application/json");
                    exchange.sendResponseHeaders(200, response.length);
                    exchange.getResponseBody().write(response);
                }
            });
            server.createContext("/api/v1/papers/benchmark-suggestions", exchange -> {
                try (exchange) {
                    String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8);
                    if (!"POST".equals(exchange.getRequestMethod())
                            || !"application/pdf".equals(exchange.getRequestHeaders().getFirst("Content-Type"))
                            || !"pdf-test-key".equals(exchange.getRequestHeaders().getFirst("X-Service-Key"))) {
                        exchange.sendResponseHeaders(400, -1);
                        return;
                    }
                    int status = switch (body) {
                        case "%PDF-1.7\nunreadable suggestions" -> 422;
                        case "%PDF-1.7\noversize suggestions" -> 413;
                        case "%PDF-1.7\ntimed out suggestions" -> 504;
                        case "%PDF-1.7\nbenchmark suggestion fixture", "%PDF-1.7\nempty suggestions" -> 200;
                        default -> 400;
                    };
                    if (status != 200) {
                        exchange.sendResponseHeaders(status, -1);
                        return;
                    }
                    byte[] data = (body.endsWith("empty suggestions") ? "[]"
                            : "[{\"benchmark\":\"GSM8K\",\"page\":3},{\"benchmark\":\"MATH\",\"page\":5}]")
                            .getBytes(StandardCharsets.UTF_8);
                    exchange.getResponseHeaders().set("Content-Type", "application/json");
                    exchange.sendResponseHeaders(200, data.length);
                    exchange.getResponseBody().write(data);
                }
            });
            server.start();
            return server;
        } catch (Exception exception) {
            throw new IllegalStateException(exception);
        }
    }
}
