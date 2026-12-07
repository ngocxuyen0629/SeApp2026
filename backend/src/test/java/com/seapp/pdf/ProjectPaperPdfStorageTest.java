package com.seapp.pdf;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.when;

import java.nio.charset.StandardCharsets;
import java.util.UUID;

import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.client.AiServiceClient;
import com.seapp.dto.paper.AddPaperRequest;
import com.seapp.dto.paper.UpdateProjectPaperRequest;
import com.seapp.enums.RelevanceStatus;
import com.seapp.enums.UserRole;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperPdfRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;
import com.seapp.service.PaperService;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;

@SpringBootTest
@TestPropertySource(properties = "spring.datasource.url=jdbc:h2:mem:pdf-storage;MODE=PostgreSQL;DB_CLOSE_DELAY=-1")
class ProjectPaperPdfStorageTest {
    @Autowired ProjectPaperPdfStorage storage;
    @Autowired ProjectPaperPdfRepository uploads;
    @Autowired UserRepository users;
    @Autowired ResearchProjectRepository projects;
    @Autowired PaperService papers;
    @MockitoBean AiServiceClient aiClient;

    @Test
    void storesOriginalBytesOnceWithoutExtractingTextAndRestrictsAccess() {
        var owner = user();
        var stranger = user();
        var project = projects.save(ResearchProject.builder().user(owner).title("Fixture")
                .originalIdea("Fixture").build());
        var bytes = "%PDF-opaque bytes".getBytes(StandardCharsets.US_ASCII);
        var file = new MockMultipartFile("file", "original.pdf", "application/pdf", bytes);
        when(aiClient.readPdfMetadata(bytes)).thenReturn(new AiServiceClient.PdfMetadata("Embedded title", "A. Author", null));
        var saved = storage.upload(owner.getId(), project.getId(), file, null, null);

        assertThat(saved.title()).isEqualTo("Embedded title");
        assertThat(papers.detail(owner.getId(), project.getId(), saved.paperId()).relevanceStatus())
                .isEqualTo(RelevanceStatus.SELECTED);
        papers.updateProjectPaper(owner.getId(), project.getId(), saved.paperId(),
                new UpdateProjectPaperRequest(RelevanceStatus.UNREVIEWED, null, null));
        assertThat(storage.upload(owner.getId(), project.getId(), file, "Same file", null)).isEqualTo(saved);
        assertThat(papers.detail(owner.getId(), project.getId(), saved.paperId()).relevanceStatus())
                .isEqualTo(RelevanceStatus.SELECTED);
        assertThat(storage.list(owner.getId(), project.getId())).containsExactly(saved);
        assertThat(storage.file(owner.getId(), project.getId(), saved.uploadId())).isEqualTo(bytes);
        assertThat(uploads.findById(saved.uploadId()).orElseThrow().getFullText()).isNull();
        assertThatThrownBy(() -> storage.file(stranger.getId(), project.getId(), saved.uploadId()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void attachesToExistingProjectPaperWithoutDuplicatingOrSelectingIt() {
        var owner = user();
        var project = projects.save(ResearchProject.builder().user(owner).title("Fixture")
                .originalIdea("Fixture").build());
        var paper = papers.addPaper(owner.getId(), project.getId(), new AddPaperRequest(
                "Existing title", null, "Saved abstract", null, null, null, null, null, null));
        var bytes = "%PDF-attachment".getBytes(StandardCharsets.US_ASCII);
        var file = new MockMultipartFile("file", "different filename.pdf", "application/pdf", bytes);
        when(aiClient.readPdfMetadata(bytes, "Existing title")).thenReturn(
                new AiServiceClient.PdfMetadata("Other title", null, false),
                new AiServiceClient.PdfMetadata("Existing title", null, true));
        assertThatThrownBy(() -> storage.upload(owner.getId(), project.getId(), file, null, paper.paper().id()))
                .isInstanceOf(IllegalArgumentException.class).hasMessageContaining("paper's title");
        assertThat(storage.list(owner.getId(), project.getId())).isEmpty();
        var saved = storage.upload(owner.getId(), project.getId(), file, null, paper.paper().id());

        assertThat(saved.paperId()).isEqualTo(paper.paper().id());
        assertThat(saved.title()).isEqualTo(paper.paper().title());
        assertThat(storage.upload(owner.getId(), project.getId(), file, null, paper.paper().id())).isEqualTo(saved);
        assertThat(papers.list(owner.getId(), project.getId())).containsExactly(paper);
        assertThat(storage.list(owner.getId(), project.getId())).containsExactly(saved);
        assertThatThrownBy(() -> storage.upload(owner.getId(), project.getId(), file, null, UUID.randomUUID()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    private User user() {
        return users.save(User.builder().email(UUID.randomUUID() + "@example.test").password("unused")
                .displayName("Fixture").role(UserRole.USER).build());
    }
}
