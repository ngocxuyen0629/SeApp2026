package com.seapp.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.context.WebApplicationContext;

import com.seapp.dto.project.CreateProjectRequest;
import com.seapp.entity.ProblemProfile;
import com.seapp.entity.User;
import com.seapp.enums.ClarificationStatus;
import com.seapp.enums.UserRole;
import com.seapp.repository.ProblemProfileRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;
import com.seapp.service.ProjectService;
import com.sun.net.httpserver.HttpServer;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest
class BenchmarkSuggestionControllerTest {
    private static final String API = "/api/projects/{id}/benchmark-suggestions";
    private static final String ORIGINAL_PAPER = "https://aclanthology.org/2020.example-1.1/";
    private static final AtomicInteger aiCalls = new AtomicInteger();
    private static final AtomicReference<String> aiRequest = new AtomicReference<>();
    private static final AtomicReference<String> aiServiceKey = new AtomicReference<>();
    private static final AtomicReference<Runnable> beforeAiResponse = new AtomicReference<>();
    private static final HttpServer aiServer = startAiServer();

    @Autowired private WebApplicationContext context;
    @Autowired private UserRepository users;
    @Autowired private ProjectService projects;
    @Autowired private ResearchProjectRepository projectRows;
    @Autowired private ProblemProfileRepository profiles;
    @Autowired private JwtUtils jwt;
    @Autowired private ObjectMapper json;

    private MockMvc mvc;
    private UUID projectId;
    private String owner;
    private String stranger;

    @DynamicPropertySource
    static void aiProperties(DynamicPropertyRegistry properties) {
        properties.add("spring.datasource.url",
                () -> "jdbc:h2:mem:benchmark-suggestions;MODE=PostgreSQL;DB_CLOSE_DELAY=-1");
        properties.add("seapp.ai.base-url", () -> "http://localhost:" + aiServer.getAddress().getPort());
        properties.add("seapp.ai.service-key", () -> "test-scholarly-service");
    }

    @AfterAll
    static void stopAiServer() {
        aiServer.stop(0);
    }

    @BeforeEach
    void createProject() {
        aiCalls.set(0);
        beforeAiResponse.set(null);
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
        var user = createUser();
        owner = "Bearer " + jwt.generateToken(user);
        stranger = "Bearer " + jwt.generateToken(createUser());
        projectId = projects.createProject(user.getId(),
                new CreateProjectRequest("NLI", "Evaluate inference", "NLP")).id();
    }

    @Test
    void keeps_only_verified_suggestions_and_saves_only_the_explicit_selection() throws Exception {
        saveProfile(1, "natural language inference", ClarificationStatus.CLARIFIED);
        mvc.perform(get(API, projectId).header("Authorization", owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.searched").value(false));
        String result = mvc.perform(post(API + "/discover", projectId).header("Authorization", owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.searched").value(true))
                .andExpect(jsonPath("$.data.suggestions.length()").value(1))
                .andExpect(jsonPath("$.data.suggestions[0].originalPaperUrl").value(ORIGINAL_PAPER))
                .andExpect(jsonPath("$.data.suggestions[0].name").value("ExampleNLI"))
                .andExpect(jsonPath("$.data.suggestions[0].metricVerified").value(false))
                .andExpect(jsonPath("$.data.suggestions[0].dataVerified").value(false))
                .andExpect(jsonPath("$.data.suggestions[0].added").value(false))
                .andReturn().getResponse().getContentAsString();
        assertThat(json.readTree(aiRequest.get()).path("fields").path("task").path("value").asString())
                .isEqualTo("natural language inference");
        assertThat(aiServiceKey.get()).isEqualTo("test-scholarly-service");

        String id = json.readTree(result).at("/data/suggestions/0/id").asString();
        for (int attempt = 0; attempt < 2; attempt++) {
            mvc.perform(post(API + "/add", projectId).header("Authorization", owner)
                            .contentType(MediaType.APPLICATION_JSON).content("{\"suggestionId\":\"" + id + "\"}"))
                    .andExpect(status().isOk())
                    .andExpect(jsonPath("$.data.suggestions.length()").value(1))
                    .andExpect(jsonPath("$.data.suggestions[0].added").value(true));
        }
        assertThat(aiCalls.get()).isEqualTo(1);

        saveProfile(2, "new task under review", ClarificationStatus.DRAFT);
        mvc.perform(post(API + "/discover", projectId).header("Authorization", owner))
                .andExpect(status().isConflict());
        mvc.perform(post(API + "/add", projectId).header("Authorization", owner)
                        .contentType(MediaType.APPLICATION_JSON).content("{\"suggestionId\":\"" + id + "\"}"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.suggestions[0].added").value(true));
        mvc.perform(get(API, projectId).header("Authorization", owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.searched").value(false))
                .andExpect(jsonPath("$.data.suggestions[0].id").value(id))
                .andExpect(jsonPath("$.data.suggestions[0].added").value(true));
    }

    @Test
    void forwards_only_current_academic_query_from_confirmed_profile() throws Exception {
        for (int version = 1; version <= 2; version++) {
            profiles.save(ProblemProfile.builder().project(projectRows.getReferenceById(projectId)).version(version)
                    .clarificationStatus(ClarificationStatus.CLARIFIED)
                    .profileData(Map.of("fields", Map.of("task", Map.of("value", "NLI")),
                            "keyword_state", version == 1 ? "CURRENT" : "STALE",
                            "keyword_version", 1,
                            "search_keywords", Map.of("queries", List.of("natural language inference")))).build());
            mvc.perform(post(API + "/discover", projectId).header("Authorization", owner))
                    .andExpect(status().isOk());
            var query = json.readTree(aiRequest.get()).path("search_query");
            if (version == 1) assertThat(query.asString()).isEqualTo("natural language inference");
            else assertThat(query.isMissingNode()).isTrue();
        }
    }

    @Test
    void never_discovers_for_a_stranger_or_without_a_confirmed_profile() throws Exception {
        mvc.perform(post(API + "/discover", projectId).header("Authorization", stranger))
                .andExpect(status().isNotFound());
        mvc.perform(post(API + "/discover", projectId).header("Authorization", owner))
                .andExpect(status().isConflict());
        assertThat(aiCalls.get()).isZero();
    }

    @Test
    void discards_results_when_a_newer_profile_is_confirmed_during_discovery() throws Exception {
        saveProfile(1, "NLI", ClarificationStatus.CLARIFIED);
        beforeAiResponse.set(() -> saveProfile(2, "translation", ClarificationStatus.CLARIFIED));
        mvc.perform(post(API + "/discover", projectId).header("Authorization", owner))
                .andExpect(status().isConflict());
        mvc.perform(get(API, projectId).header("Authorization", owner))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.searched").value(false))
                .andExpect(jsonPath("$.data.suggestions.length()").value(0));
    }

    private User createUser() {
        return users.save(User.builder().email(UUID.randomUUID() + "@seapp.dev")
                .password("hash").displayName("Test User").role(UserRole.USER).emailVerified(true).build());
    }

    private void saveProfile(int version, String task, ClarificationStatus status) {
        profiles.save(ProblemProfile.builder().project(projectRows.getReferenceById(projectId)).version(version)
                .clarificationStatus(status).profileData(Map.of("fields", Map.of("task", Map.of("value", task)))).build());
    }

    private static HttpServer startAiServer() {
        try {
            var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/api/v1/papers/profile-benchmark-suggestions", exchange -> {
                aiCalls.incrementAndGet();
                aiRequest.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
                aiServiceKey.set(exchange.getRequestHeaders().getFirst("X-Service-Key"));
                Runnable updateProfile = beforeAiResponse.getAndSet(null);
                if (updateProfile != null) updateProfile.run();
                byte[] response = """
                        [
                          {"name":"ExampleNLI","originalPaperUrl":"%s","reason":"Matches inference.",
                           "evidence":{
                             "task":{"url":"%s","quote":"Natural language inference"}
                           }},
                          {"name":"MissingEvidence","originalPaperUrl":"%s","reason":"Unverified benchmark"}
                        ]
                        """.formatted(ORIGINAL_PAPER, ORIGINAL_PAPER, ORIGINAL_PAPER)
                        .getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().set("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, response.length);
                try (var stream = exchange.getResponseBody()) {
                    stream.write(response);
                }
            });
            server.start();
            return server;
        } catch (IOException exception) {
            throw new IllegalStateException(exception);
        }
    }
}
