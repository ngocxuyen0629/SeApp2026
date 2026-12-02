package com.seapp.controller;

import static org.hamcrest.Matchers.hasSize;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.context.WebApplicationContext;

import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;

/**
 * End-to-end test cho PaperController: đi qua đúng chuỗi filter bảo mật (JWT thật).
 */
@SpringBootTest
@Transactional
class PaperControllerTest {
    private static final String PDF = "/api/projects/{projectId}/papers/pdf";

    @Autowired
    private WebApplicationContext context;

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private PaperRepository paperRepository;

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
                .title("Dự án kiểm thử")
                .originalIdea("Kiểm thử controller")
                .build());
        ownerToken = jwtUtils.generateToken(owner);
        strangerToken = jwtUtils.generateToken(stranger);
    }

    private UUID addPaper() throws Exception {
        String body = """
                {
                  "title": "Attention Is All You Need",
                  "doi": "10.5555/3295222.3295349",
                  "abstractText": "We propose the Transformer.",
                  "publicationYear": 2017,
                  "publicationVenue": "NeurIPS",
                  "sourceProvider": "openalex",
                  "externalId": "W123",
                  "authors": ["Vaswani", "Shazeer"],
                  "sourceUrl": "https://example.org/paper"
                }
                """;
        mockMvc.perform(post("/api/projects/{projectId}/papers", project.getId())
                .header("Authorization", "Bearer " + ownerToken)
                .contentType(MediaType.APPLICATION_JSON)
                .content(body))
                .andExpect(status().isCreated())
                .andExpect(jsonPath("$.data.paper.title").value("Attention Is All You Need"))
                .andExpect(jsonPath("$.data.paper.evidenceLevel").value("abstract_only"));
        return paperRepository.findAll().get(0).getId();
    }

    @Test
    @DisplayName("Thiếu token thì mọi endpoint paper đều trả 401")
    void endpoints_requireToken() throws Exception {
        mockMvc.perform(get("/api/papers/{paperId}", UUID.randomUUID()))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/projects/{projectId}/papers", project.getId()))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get("/api/projects/{projectId}/matrix", project.getId()))
                .andExpect(status().isUnauthorized());
    }

    @Test
    void pdfEndpointsRequireAuthenticationAndProjectOwnership() throws Exception {
        UUID uploadId = UUID.randomUUID();
        var file = new MockMultipartFile("file", "paper.pdf", "application/pdf", new byte[] {1});
        mockMvc.perform(multipart(PDF + "/inspect", project.getId()).file(file).param("benchmark", "GSM8K"))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(multipart(PDF + "/benchmark-suggestions", project.getId()).file(file))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(post(PDF + "/{uploadId}/confirm", project.getId(), uploadId))
                .andExpect(status().isUnauthorized());
        mockMvc.perform(get(PDF, project.getId())).andExpect(status().isUnauthorized());
        mockMvc.perform(get(PDF + "/{uploadId}/file", project.getId(), uploadId))
                .andExpect(status().isUnauthorized());

        String authorization = "Bearer " + strangerToken;
        mockMvc.perform(multipart(PDF + "/inspect", project.getId()).file(file).param("benchmark", "GSM8K")
                        .header("Authorization", authorization))
                .andExpect(status().isNotFound());
        mockMvc.perform(multipart(PDF + "/benchmark-suggestions", project.getId()).file(file)
                        .header("Authorization", authorization))
                .andExpect(status().isNotFound());
        mockMvc.perform(post(PDF + "/{uploadId}/confirm", project.getId(), uploadId)
                        .contentType(MediaType.APPLICATION_JSON).content("{}").header("Authorization", authorization))
                .andExpect(status().isNotFound());
        mockMvc.perform(get(PDF, project.getId()).header("Authorization", authorization))
                .andExpect(status().isNotFound());
        mockMvc.perform(get(PDF + "/{uploadId}/file", project.getId(), uploadId)
                        .header("Authorization", authorization))
                .andExpect(status().isNotFound());
    }

    @Test
    void pdfInspectRejectsOtherContentAndOversizeFiles() throws Exception {
        var invalid = new MockMultipartFile("file", "paper.pdf", "application/pdf", new byte[] {1});
        var oversize = new MockMultipartFile("file", "paper.pdf", "application/pdf", new byte[20 * 1024 * 1024 + 1]);
        mockMvc.perform(multipart(PDF + "/inspect", project.getId()).file(invalid).param("benchmark", "GSM8K")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isBadRequest());
        mockMvc.perform(multipart(PDF + "/inspect", project.getId()).file(oversize).param("benchmark", "GSM8K")
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isPayloadTooLarge());
    }

    @Test
    @DisplayName("POST /papers: tạo bài báo trong dự án")
    void addPaper_createsPaper() throws Exception {
        addPaper();

        mockMvc.perform(get("/api/projects/{projectId}/papers", project.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data", hasSize(1)));
    }

    @Test
    @DisplayName("GET /api/papers/{id}: xem bài báo toàn cục")
    void getPaper_returnsPaper() throws Exception {
        UUID paperId = addPaper();

        mockMvc.perform(get("/api/papers/{paperId}", paperId)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.title").value("Attention Is All You Need"))
                .andExpect(jsonPath("$.data.authors", hasSize(2)));
    }

    @Test
    @DisplayName("GET /api/papers/{id}: paper không tồn tại trả 404")
    void getPaper_missingReturns404() throws Exception {
        mockMvc.perform(get("/api/papers/{paperId}", UUID.randomUUID())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("Người không sở hữu dự án không xem được bài báo của dự án")
    void listPapers_rejectsForeignUser() throws Exception {
        addPaper();

        mockMvc.perform(get("/api/projects/{projectId}/papers", project.getId())
                        .header("Authorization", "Bearer " + strangerToken))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("PATCH /papers/{id}: cập nhật trạng thái đọc và ghi chú")
    void patchPaper_updatesState() throws Exception {
        UUID paperId = addPaper();

        mockMvc.perform(patch("/api/projects/{projectId}/papers/{paperId}", project.getId(), paperId)
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"relevanceStatus":"SELECTED","readingStatus":"READ","userNote":"Đã đọc"}"""))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data.relevanceStatus").value("SELECTED"))
                .andExpect(jsonPath("$.data.readingStatus").value("READ"))
                .andExpect(jsonPath("$.data.userNote").value("Đã đọc"));
    }

    @Test
    @DisplayName("DELETE /papers/{id}: gỡ bài báo khỏi dự án")
    void deletePaper_removesLink() throws Exception {
        UUID paperId = addPaper();

        mockMvc.perform(delete("/api/projects/{projectId}/papers/{paperId}", project.getId(), paperId)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isNoContent());

        mockMvc.perform(get("/api/projects/{projectId}/papers", project.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.data", hasSize(0)));
    }

    @Test
    @DisplayName("POST /papers/{id}: gắn lại bài báo đã có vào dự án")
    void linkPaper_relinksExistingPaper() throws Exception {
        UUID paperId = addPaper();
        mockMvc.perform(delete("/api/projects/{projectId}/papers/{paperId}", project.getId(), paperId)
                .header("Authorization", "Bearer " + ownerToken)).andExpect(status().isNoContent());

        mockMvc.perform(post("/api/projects/{projectId}/papers/{paperId}", project.getId(), paperId)
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(status().isCreated());

        mockMvc.perform(get("/api/projects/{projectId}/papers", project.getId())
                        .header("Authorization", "Bearer " + ownerToken))
                .andExpect(jsonPath("$.data", hasSize(1)));
    }

    @Test
    @DisplayName("Body không hợp lệ trả 400 kèm thông báo lỗi")
    void addPaper_invalidBodyReturns400() throws Exception {
        mockMvc.perform(post("/api/projects/{projectId}/papers", project.getId())
                        .header("Authorization", "Bearer " + ownerToken)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"title\":\"\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.status").value("error"));
    }
}
