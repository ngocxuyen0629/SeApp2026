package com.seapp.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.WebApplicationContext;

import com.seapp.client.AiScholarClient;
import com.seapp.dto.PaperMetadata;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

/**
 * End-to-end test cho LiteratureSearchController.
 */
@SpringBootTest
@Transactional
class LiteratureSearchControllerTest {

    @MockitoBean
    private AiScholarClient aiScholarClient;

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private PasswordEncoder passwordEncoder;

    @Autowired
    private JwtUtils jwtUtils;

    private MockMvc mockMvc;
    private User owner;
    private User stranger;
    private ResearchProject project;
    private String ownerToken;
    private String strangerToken;

    @BeforeEach
    void setUp() {
        mockMvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();

        owner = userRepository.save(User.builder()
                .email("owner-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret123"))
                .displayName("Owner")
                .role(UserRole.USER)
                .build());
        stranger = userRepository.save(User.builder()
                .email("stranger-" + UUID.randomUUID() + "@seapp.dev")
                .password(passwordEncoder.encode("secret123"))
                .displayName("Stranger")
                .role(UserRole.USER)
                .build());
        project = projectRepository.save(ResearchProject.builder()
                .user(owner)
                .title("Dự án")
                .originalIdea("Ý tưởng")
                .build());
        ownerToken = jwtUtils.generateToken(owner);
        strangerToken = jwtUtils.generateToken(stranger);

        when(aiScholarClient.search(anyString(), anyString(), anyInt(), anyInt())).thenReturn(List.of(
                new PaperMetadata("openalex", "W1", "Paper một", List.of("A"), 2023, "ICML", "10.1000/1",
                        "https://example.org/1", "Tóm tắt", 4, "{\"cited_by_count\":4}")));
    }

    @Test
    @DisplayName("POST literature-searches: chạy tìm kiếm và trả kết quả")
    void search_returnsResults() throws Exception {
        mockMvc.perform(post("/api/projects/{projectId}/literature-searches", project.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"query":"transformer","provider":"openalex","perPage":10,"page":1}"""))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.status").value("COMPLETED"))
                .andExpect(jsonPath("$.data.resultCount").value(1))
                .andExpect(jsonPath("$.data.results[0].paper.title").value("Paper một"));
    }

    @Test
    @DisplayName("GET literature-searches: danh sách lượt tìm của dự án")
    void list_returnsSearches() throws Exception {
        mockMvc.perform(post("/api/projects/{projectId}/literature-searches", project.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"query":"transformer","provider":"openalex"}"""))
                .andExpect(status().isCreated());

        mockMvc.perform(get("/api/projects/{projectId}/literature-searches", project.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].resultCount").value(1));
    }

    @Test
    @DisplayName("GET /api/literature-searches/{id}: chi tiết một lượt tìm")
    void getById_returnsSearch() throws Exception {
        String id = createSearchId();

        mockMvc.perform(get("/api/literature-searches/{id}", id)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.query").value("transformer"));
    }

    @Test
    @DisplayName("Thiếu token thì trả 401")
    void endpoints_requireToken() throws Exception {
        mockMvc.perform(get("/api/projects/{projectId}/literature-searches", project.getId()))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post("/api/projects/{projectId}/literature-searches", project.getId())
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{}"))
                .andExpect(status().isUnauthorized());
    }

    @Test
    @DisplayName("Người không sở hữu dự án không chạy được tìm kiếm")
    void search_rejectsForeignUser() throws Exception {
        mockMvc.perform(post("/api/projects/{projectId}/literature-searches", project.getId())
                        .header("Authorization", "Bearer " + strangerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"query":"transformer","provider":"openalex"}"""))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("Người khác không xem được chi tiết lượt tìm")
    void getById_rejectsForeignUser() throws Exception {
        String id = createSearchId();

        mockMvc.perform(get("/api/literature-searches/{id}", id)
                        .header("Authorization", "Bearer " + strangerToken))
                .andExpect(status().isNotFound());
    }

    private String createSearchId() throws Exception {
        String json = mockMvc.perform(post("/api/projects/{projectId}/literature-searches", project.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"query":"transformer","provider":"openalex"}"""))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        int start = json.indexOf("\"id\":\"") + "\"id\":\"".length();
        int end = json.indexOf('"', start);
        return json.substring(start, end);
    }
}
