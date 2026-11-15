package com.seapp.controller;

import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.springframework.security.test.web.servlet.setup.SecurityMockMvcConfigurers.springSecurity;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;

import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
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

import com.seapp.client.ClarificationClient;
import com.seapp.dto.PaperMetadata;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.UserRole;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.security.JwtUtils;
import tools.jackson.databind.ObjectMapper;

@SpringBootTest
@Transactional
class WorkspaceSourceControllerTest {
    @Autowired WebApplicationContext context;
    @Autowired UserRepository users;
    @Autowired ResearchProjectRepository projects;
    @Autowired PasswordEncoder passwords;
    @Autowired JwtUtils jwt;
    @Autowired ObjectMapper json;
    @MockitoBean ClarificationClient client;
    private MockMvc mvc;
    private String token, stranger;
    private UUID project;
    private final String detail = "{\"action\":\"get_paper_details\",\"doi\":\"10.1234/test\"}";

    private User user() {
        return users.save(User.builder().email(UUID.randomUUID() + "@seapp.dev").password(passwords.encode("secret123"))
                .displayName("Source test").role(UserRole.USER).build());
    }

    @BeforeEach void setup() {
        mvc = MockMvcBuilders.webAppContextSetup(context).apply(springSecurity()).build();
        var owner = user();
        token = jwt.generateToken(owner);
        stranger = jwt.generateToken(user());
        project = projects.save(ResearchProject.builder().user(owner).title("Sources").originalIdea("Synthetic idea").build()).getId();
    }

    @Test void requiresAuthenticationAndOwnership() throws Exception {
        mvc.perform(post("/api/projects/{p}/chat/sources", project).contentType(MediaType.APPLICATION_JSON).content(detail))
                .andExpect(status().isUnauthorized());
        mvc.perform(post("/api/projects/{p}/chat/sources", project).header("Authorization", "Bearer " + stranger)
                .contentType(MediaType.APPLICATION_JSON).content(detail)).andExpect(status().isNotFound());
        verifyNoInteractions(client);
    }

    @Test void validatesSourceArgumentsBeforeCallingAi() throws Exception {
        for (String body : List.of(
                "{\"action\":\"explore_citations\",\"paper_id\":\"" + UUID.randomUUID() + "\",\"relation\":\"citations\",\"limit\":51}",
                "{\"action\":\"get_paper_details\",\"doi\":\"http://127.0.0.1/private\"}",
                "{\"action\":\"recommend_papers\",\"paper_ids\":[]}",
                "{\"action\":\"anything\"}")) {
            mvc.perform(post("/api/projects/{p}/chat/sources", project).header("Authorization", "Bearer " + token)
                    .contentType(MediaType.APPLICATION_JSON).content(body)).andExpect(status().isBadRequest());
        }
        verifyNoInteractions(client);
    }

    @Test void sourceMetadataIsReturnedWithProvenanceAndOriginalTitle() throws Exception {
        when(client.sources(eq(project), any())).thenReturn(List.of(new PaperMetadata("openalex", "W1", "Original title",
                List.of("Author"), 2025, "Venue", "10.1234/test", "https://example.org", "Abstract", null, null)));
        mvc.perform(post("/api/projects/{p}/chat/sources", project).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content(detail)).andExpect(status().isOk())
                .andExpect(jsonPath("$.data[0].metadata.title").value("Original title"))
                .andExpect(jsonPath("$.data[0].metadata.sourceProvider").value("openalex"));
    }

    @Test void foreignSeedIsRejectedEvenInsideAnOwnedProject() throws Exception {
        mvc.perform(post("/api/projects/{p}/chat/sources", project).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"action\":\"explore_citations\",\"paper_id\":\"" + UUID.randomUUID()
                        + "\",\"relation\":\"references\"}"))
                .andExpect(status().isNotFound());
        verifyNoInteractions(client);
    }

    @Test void discoveryDedupesPapersAndNewLinksRemainCandidatesWithoutChangingTheSeed() throws Exception {
        var created = mvc.perform(post("/api/projects/{p}/papers", project).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"title\":\"Seed\",\"sourceProvider\":\"openalex\",\"externalId\":\"W1\"}"))
                .andExpect(status().isCreated()).andReturn();
        String seed = json.readTree(created.getResponse().getContentAsString()).at("/data/paper/id").asText();
        mvc.perform(patch("/api/projects/{p}/papers/{id}", project, seed).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"relevanceStatus\":\"SELECTED\"}"))
                .andExpect(status().isOk());
        var metadata = new PaperMetadata("openalex", "W2", "New candidate", List.of("Author"), 2025, "Venue",
                "10.1234/new", "https://example.org/new", "Abstract", null, null);
        when(client.sources(eq(project), any())).thenReturn(List.of(metadata, metadata));
        var fetched = mvc.perform(post("/api/projects/{p}/chat/sources", project).header("Authorization", "Bearer " + token)
                .contentType(MediaType.APPLICATION_JSON).content("{\"action\":\"explore_citations\",\"paper_id\":\"" + seed
                        + "\",\"relation\":\"references\"}"))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.length()").value(1)).andReturn();
        String candidate = json.readTree(fetched.getResponse().getContentAsString()).at("/data/0/id").asText();
        mvc.perform(get("/api/projects/{p}/papers", project).header("Authorization", "Bearer " + token))
                .andExpect(jsonPath("$.data.length()").value(1));
        mvc.perform(post("/api/projects/{p}/papers/{id}", project, candidate).header("Authorization", "Bearer " + token))
                .andExpect(status().isCreated()).andExpect(jsonPath("$.data.relevanceStatus").value("UNREVIEWED"));
        mvc.perform(get("/api/projects/{p}/papers/{id}", project, seed).header("Authorization", "Bearer " + token))
                .andExpect(status().isOk()).andExpect(jsonPath("$.data.relevanceStatus").value("SELECTED"));
    }
}
