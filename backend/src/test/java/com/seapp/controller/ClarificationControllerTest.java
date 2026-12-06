package com.seapp.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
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
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.context.WebApplicationContext;

import com.seapp.client.ClarificationClient;
import com.seapp.entity.User;
import com.seapp.enums.ClarificationStatus;
import com.seapp.enums.UserRole;
import com.seapp.repository.ProblemProfileRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** The M2 gateway: ownership checks, id/revision defaults, error mapping and profile mirroring. */
@SpringBootTest
@Transactional
class ClarificationControllerTest {

    @Autowired private WebApplicationContext context;
    @Autowired private UserRepository userRepository;
    @Autowired private PasswordEncoder passwordEncoder;
    @Autowired private JwtUtils jwtUtils;
    @Autowired private ObjectMapper json;
    @Autowired private ProblemProfileRepository profileRepository;

    @MockitoBean private ClarificationClient client;

    private MockMvc mvc;
    private String token;
    private String strangerToken;
    private String projectId;
    private UUID project;

    @BeforeEach
    void setUp() throws Exception {
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
        token = jwtUtils.generateToken(newUser("owner"));
        strangerToken = jwtUtils.generateToken(newUser("stranger"));
        MvcResult r = mvc.perform(post("/api/projects").header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"title\":\"Tutoring\",\"originalIdea\":\"Does AI tutoring help?\"}"))
                .andExpect(status().isCreated()).andReturn();
        projectId = json.readTree(r.getResponse().getContentAsString()).at("/data/id").asString();
        project = UUID.fromString(projectId);
    }

    private User newUser(String name) {
        return userRepository.save(User.builder().email(name + "-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret123")).displayName(name).role(UserRole.USER).build());
    }

    private JsonNode view(int revision, int version, String clarificationStatus) throws Exception {
        return json.readTree("""
                {"sessionId":"%s","projectId":"%s","revision":%d,"runStatus":"WAITING_USER",
                 "profile":{"version":%d,"clarificationStatus":"%s","createdBy":"AI",
                            "profileData":{"topic":"AI tutoring","fields":{"domain":{"value":"Education"}}}},
                 "reply":{"kind":"QUESTION","question":"Who are the students?","options":["A","B"]}}
                """.formatted(projectId, projectId, revision, version, clarificationStatus));
    }

    private String stage(String name) throws Exception {
        MvcResult r = mvc.perform(get("/api/projects/{p}/journey", projectId).header("Authorization", "Bearer " + token))
                .andReturn();
        for (JsonNode s : json.readTree(r.getResponse().getContentAsString()).at("/data/stages")) {
            if (name.equals(s.get("stage").asString())) {
                return s.get("status").asString();
            }
        }
        return null;
    }

    @Test
    @DisplayName("Mở phiên: gửi ý tưởng gốc, dùng projectId làm sessionId và lưu snapshot hồ sơ")
    void openSession() throws Exception {
        when(client.createSession(eq(project), any())).thenReturn(view(0, 1, "DRAFT"));

        mvc.perform(post("/api/projects/{p}/clarification/session", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.reply.question").value("Who are the students?"))
                .andExpect(jsonPath("$.data.profile.version").value(1));

        ArgumentCaptor<JsonNode> body = ArgumentCaptor.forClass(JsonNode.class);
        verify(client).createSession(eq(project), body.capture());
        assertThat(body.getValue().get("sessionId").asString()).isEqualTo(projectId);
        assertThat(body.getValue().get("originalIdea").asString()).isEqualTo("Does AI tutoring help?");
        assertThat(body.getValue().get("initialVersion").asInt()).isEqualTo(1);

        var saved = profileRepository.findByProjectIdAndVersion(project, 1).orElseThrow();
        assertThat(saved.getClarificationStatus()).isEqualTo(ClarificationStatus.DRAFT);
        assertThat(saved.getProfileData()).containsEntry("topic", "AI tutoring");
        // a draft profile must not complete the clarification stage
        assertThat(stage("IDEA_CLARIFICATION")).isEqualTo("IN_PROGRESS");
    }

    @Test
    @DisplayName("Turn: tự điền expectedRevision và clientTurnId; hồ sơ CLARIFIED hoàn thành chặng làm rõ")
    void turnFillsDefaultsAndConfirmedProfileAdvancesStage() throws Exception {
        when(client.getSession(project, project)).thenReturn(view(4, 1, "IN_PROGRESS"));
        when(client.post(eq(project), eq(project), eq("turns"), any())).thenReturn(view(6, 2, "CLARIFIED"));

        mvc.perform(post("/api/projects/{p}/clarification/turns", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"text\":\"University students\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.revision").value(6));

        ArgumentCaptor<JsonNode> body = ArgumentCaptor.forClass(JsonNode.class);
        verify(client).post(eq(project), eq(project), eq("turns"), body.capture());
        assertThat(body.getValue().get("expectedRevision").asInt()).isEqualTo(4);
        assertThat(UUID.fromString(body.getValue().get("clientTurnId").asString())).isNotNull();
        assertThat(body.getValue().get("text").asString()).isEqualTo("University students");

        assertThat(profileRepository.findByProjectIdAndVersion(project, 2).orElseThrow().getClarificationStatus())
                .isEqualTo(ClarificationStatus.CLARIFIED);
        assertThat(stage("IDEA_CLARIFICATION")).isEqualTo("COMPLETED");
        assertThat(stage("LITERATURE_DISCOVERY")).isEqualTo("IN_PROGRESS");
        mvc.perform(get("/api/projects/{p}", projectId).header("Authorization", "Bearer " + token))
                 .andExpect(jsonPath("$.data.automaticSearchRequested").value(true));
    }

    @Test
    void onlyExplicitConfirmationRecordsAutomaticSearchIntent() throws Exception {
        when(client.getSession(project, project)).thenReturn(view(4, 1, "IN_PROGRESS"));
        when(client.post(eq(project), eq(project), eq("actions"), any())).thenReturn(view(5, 2, "CLARIFIED"));

        mvc.perform(post("/api/projects/{p}/clarification/actions", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"action\":\"confirm\",\"profileVersion\":1,\"findPapers\":true}"))
                .andExpect(status().isOk());

        assertThat(stage("LITERATURE_DISCOVERY")).isEqualTo("IN_PROGRESS");
        mvc.perform(get("/api/projects/{p}", projectId).header("Authorization", "Bearer " + token))
                .andExpect(jsonPath("$.data.automaticSearchRequested").value(true));
        ArgumentCaptor<JsonNode> forwarded = ArgumentCaptor.forClass(JsonNode.class);
        verify(client).post(eq(project), eq(project), eq("actions"), forwarded.capture());
        assertThat(forwarded.getValue().has("findPapers")).isFalse();
    }

    @Test
    void confirmationAfterManualAdvanceDoesNotRequestAutomaticSearch() throws Exception {
        when(client.createSession(eq(project), any())).thenReturn(view(1, 1, "DRAFT"));
        when(client.getSession(project, project)).thenReturn(view(1, 1, "DRAFT"));
        when(client.post(eq(project), eq(project), eq("actions"), any())).thenReturn(view(2, 2, "CLARIFIED"));

        mvc.perform(post("/api/projects/{p}/clarification/session", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        mvc.perform(post("/api/projects/{p}/journey/advance", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"stage\":\"IDEA_CLARIFICATION\"}"))
                .andExpect(status().isOk());
        mvc.perform(post("/api/projects/{p}/clarification/actions", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"action\":\"confirm\",\"profileVersion\":1,\"findPapers\":true}"))
                .andExpect(status().isOk());
        mvc.perform(get("/api/projects/{p}", projectId).header("Authorization", "Bearer " + token))
                .andExpect(jsonPath("$.data.automaticSearchRequested").value(false));
    }

    @Test
    @DisplayName("Đồng bộ hồ sơ idempotent: cùng version chỉ cập nhật một dòng")
    void mirrorIsIdempotentPerVersion() throws Exception {
        when(client.getSession(project, project)).thenReturn(view(1, 1, "IN_PROGRESS"));
        for (int i = 0; i < 3; i++) {
            mvc.perform(get("/api/projects/{p}/clarification/session", projectId).header("Authorization", "Bearer " + token))
                    .andExpect(status().isOk());
        }
        assertThat(profileRepository.findByProjectIdOrderByVersionDesc(project)).hasSize(1);
    }

    @Test
    @DisplayName("Action: tự thêm commandId/expectedRevision nhưng giữ nguyên giá trị client đã gửi")
    void actionDefaults() throws Exception {
        when(client.getSession(project, project)).thenReturn(view(9, 1, "IN_PROGRESS"));
        when(client.post(eq(project), eq(project), eq("actions"), any())).thenReturn(view(10, 1, "IN_PROGRESS"));

        mvc.perform(post("/api/projects/{p}/clarification/actions", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"action\":\"skip\"}")).andExpect(status().isOk());
        mvc.perform(post("/api/projects/{p}/clarification/actions", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"action\":\"review\",\"profileVersion\":1,\"expectedRevision\":3,"
                        + "\"commandId\":\"44444444-4444-4444-8444-444444444444\"}")).andExpect(status().isOk());

        ArgumentCaptor<JsonNode> body = ArgumentCaptor.forClass(JsonNode.class);
        verify(client, org.mockito.Mockito.times(2)).post(eq(project), eq(project), eq("actions"), body.capture());
        ObjectNode first = (ObjectNode) body.getAllValues().get(0);
        ObjectNode second = (ObjectNode) body.getAllValues().get(1);
        assertThat(first.get("expectedRevision").asInt()).isEqualTo(9);
        assertThat(first.get("commandId").asString()).isNotBlank();
        assertThat(second.get("expectedRevision").asInt()).isEqualTo(3);
        assertThat(second.get("commandId").asString()).isEqualTo("44444444-4444-4444-8444-444444444444");
    }

    @Test
    @DisplayName("Lỗi 4xx của AI giữ nguyên mã (409/422), 5xx và mất kết nối thành 502")
    void errorMapping() throws Exception {
        String conflict = "{\"errorCode\":\"REVISION_CONFLICT\",\"message\":\"stale\"}";
        when(client.getSession(project, project)).thenThrow(new HttpClientErrorException(HttpStatus.CONFLICT, "c",
                conflict.getBytes(), StandardCharsets.UTF_8));
        mvc.perform(get("/api/projects/{p}/clarification/session", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value("CONFLICT"))
                .andExpect(jsonPath("$.message").value("REVISION_CONFLICT: stale"));

        org.mockito.Mockito.doThrow(new HttpClientErrorException(HttpStatus.UNPROCESSABLE_ENTITY, "v",
                "{\"errorCode\":\"VALIDATION_FAILED\",\"message\":\"bad\"}".getBytes(), StandardCharsets.UTF_8))
                .when(client).getSession(project, project);
        mvc.perform(get("/api/projects/{p}/clarification/session", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isUnprocessableEntity());

        org.mockito.Mockito.doThrow(new HttpServerErrorException(HttpStatus.GATEWAY_TIMEOUT, "t",
                "{\"errorCode\":\"LLM_TIMEOUT\",\"message\":\"slow\"}".getBytes(), StandardCharsets.UTF_8))
                .when(client).getSession(project, project);
        mvc.perform(get("/api/projects/{p}/clarification/session", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isBadGateway()).andExpect(jsonPath("$.errorCode").value("AI_SERVICE_ERROR"));

        org.mockito.Mockito.doThrow(new ResourceAccessException("connection refused")).when(client).getSession(project, project);
        mvc.perform(get("/api/projects/{p}/clarification/session", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isBadGateway());

        // 401 from the AI service means the backend's service key is wrong: not the user's fault, so 502
        org.mockito.Mockito.doThrow(new HttpClientErrorException(HttpStatus.UNAUTHORIZED, "u",
                "{\"errorCode\":\"UNAUTHORIZED\",\"message\":\"key\"}".getBytes(), StandardCharsets.UTF_8))
                .when(client).getSession(project, project);
        mvc.perform(get("/api/projects/{p}/clarification/session", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isBadGateway());
    }

    @Test
    @DisplayName("Người lạ và request thiếu token không chạm tới AI service")
    void ownershipIsCheckedBeforeAnyCall() throws Exception {
        String[] gets = { "session", "messages", "profiles" };
        for (String path : gets) {
            mvc.perform(get("/api/projects/{p}/clarification/" + path, projectId)).andExpect(status().isUnauthorized());
            mvc.perform(get("/api/projects/{p}/clarification/" + path, projectId).header("Authorization", "Bearer " + strangerToken))
                    .andExpect(status().isNotFound());
        }
        for (String path : new String[] { "session", "turns", "actions", "retry" }) {
            mvc.perform(post("/api/projects/{p}/clarification/" + path, projectId).header("Authorization", "Bearer " + strangerToken)
                    .contentType(MediaType.APPLICATION_JSON)
                    .content("{\"text\":\"hi\",\"action\":\"skip\",\"clientTurnId\":\"" + UUID.randomUUID() + "\"}"))
                    .andExpect(status().isNotFound());
        }
        verifyNoInteractions(client);
    }

    @Test
    @DisplayName("Validate: text rỗng/quá dài và retry thiếu clientTurnId bị từ chối trước khi gọi AI")
    void validation() throws Exception {
        mvc.perform(post("/api/projects/{p}/clarification/turns", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"text\":\"  \"}")).andExpect(status().isBadRequest());
        mvc.perform(post("/api/projects/{p}/clarification/turns", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"text\":\"" + "x".repeat(8001) + "\"}"))
                .andExpect(status().isBadRequest());
        mvc.perform(post("/api/projects/{p}/clarification/retry", projectId).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{}")).andExpect(status().isBadRequest());
        verify(client, never()).post(any(), any(), any(), any());
    }

    @Test
    @DisplayName("Messages/profiles chuyển tiếp afterSequence và không đồng bộ hồ sơ")
    void historyEndpoints() throws Exception {
        when(client.getList(project, project, "messages", 5)).thenReturn(json.readTree("{\"messages\":[{\"sequence\":6}]}"));
        when(client.getList(project, project, "profiles", null)).thenReturn(json.readTree("{\"profiles\":[]}"));
        mvc.perform(get("/api/projects/{p}/clarification/messages?afterSequence=5", projectId)
                .header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.messages[0].sequence").value(6));
        mvc.perform(get("/api/projects/{p}/clarification/profiles", projectId).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk());
        assertThat(profileRepository.findByProjectIdOrderByVersionDesc(project)).isEmpty();
    }
}
