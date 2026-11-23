package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.PaperMetadata;
import com.seapp.dto.paper.AddPaperRequest;
import com.seapp.dto.paper.PaperDetailDto;
import com.seapp.dto.paper.UpdateProjectPaperRequest;
import com.seapp.entity.Paper;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.ReadingStatus;
import com.seapp.enums.RelevanceStatus;
import com.seapp.enums.UserRole;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

/**
 * Integration test cho PaperService (dùng H2 + create-drop).
 * Trọng tâm: các hàm mới gộp từ nhánh feature/search-api.
 */
@SpringBootTest
@Transactional
class PaperServiceTest {

    @Autowired
    private PaperService paperService;

    @Autowired
    private PaperRepository paperRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private UserRepository userRepository;

    private User owner;
    private User stranger;
    private ResearchProject project;

    @BeforeEach
    void setUp() {
        owner = userRepository.save(User.builder()
                .email("owner-" + UUID.randomUUID() + "@seapp.dev")
                .password("secret-hash")
                .displayName("Owner")
                .role(UserRole.USER)
                .build());
        stranger = userRepository.save(User.builder()
                .email("stranger-" + UUID.randomUUID() + "@seapp.dev")
                .password("secret-hash")
                .displayName("Stranger")
                .role(UserRole.USER)
                .build());
        project = projectRepository.save(ResearchProject.builder()
                .user(owner)
                .title("Dự án kiểm thử")
                .originalIdea("Kiểm thử tích hợp")
                .build());
    }

    private Paper givenPaper() {
        return paperRepository.save(Paper.builder()
                .title("Attention Is All You Need")
                .doi("10.5555/3295222.3295349")
                .abstractText("We propose the Transformer.")
                .publicationYear(2017)
                .publicationVenue("NeurIPS")
                .sourceProvider("openalex")
                .externalId("W123")
                .authors("[\"Vaswani\",\"Shazeer\"]")
                .build());
    }

    @Test
    @DisplayName("linkPaper: tạo liên kết với Paper đã tồn tại, enum không bị null")
    void linkPaper_createsLinkWithDefaultEnums() {
        Paper paper = givenPaper();

        PaperDetailDto dto = paperService.linkPaper(owner.getId(), project.getId(), paper.getId());

        assertThat(dto.paper().id()).isEqualTo(paper.getId());
        assertThat(dto.relevanceStatus()).isEqualTo(RelevanceStatus.UNREVIEWED);
        assertThat(dto.readingStatus()).isEqualTo(ReadingStatus.UNREAD);
    }

    @Test
    @DisplayName("linkPaper: gọi lại lần hai không tạo liên kết trùng")
    void linkPaper_isIdempotent() {
        Paper paper = givenPaper();

        assertThat(paperService.linkPaper(owner.getId(), project.getId(), paper.getId()).newlyLinked()).isTrue();
        assertThat(paperService.linkPaper(owner.getId(), project.getId(), paper.getId()).newlyLinked()).isFalse();

        assertThat(paperService.list(owner.getId(), project.getId())).hasSize(1);
    }

    @Test
    @DisplayName("linkPaper: người không sở hữu dự án bị chặn")
    void linkPaper_rejectsForeignProject() {
        Paper paper = givenPaper();

        assertThatThrownBy(() -> paperService.linkPaper(stranger.getId(), project.getId(), paper.getId()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("linkPaper: paper không tồn tại trả về lỗi 404")
    void linkPaper_failsWhenPaperMissing() {
        UUID missing = UUID.randomUUID();

        assertThatThrownBy(() -> paperService.linkPaper(owner.getId(), project.getId(), missing))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("updateProjectPaper: cập nhật trạng thái và ghi chú")
    void updateProjectPaper_updatesFields() {
        Paper paper = givenPaper();
        paperService.linkPaper(owner.getId(), project.getId(), paper.getId());

        PaperDetailDto dto = paperService.updateProjectPaper(owner.getId(), project.getId(), paper.getId(),
                new UpdateProjectPaperRequest(RelevanceStatus.SELECTED, ReadingStatus.READ, "Ghi chú của tôi"));

        assertThat(dto.relevanceStatus()).isEqualTo(RelevanceStatus.SELECTED);
        assertThat(dto.readingStatus()).isEqualTo(ReadingStatus.READ);
        assertThat(dto.userNote()).isEqualTo("Ghi chú của tôi");
    }

    @Test
    @DisplayName("updateProjectPaper: field null thì giữ nguyên giá trị cũ")
    void updateProjectPaper_ignoresNullFields() {
        Paper paper = givenPaper();
        paperService.linkPaper(owner.getId(), project.getId(), paper.getId());
        paperService.updateProjectPaper(owner.getId(), project.getId(), paper.getId(),
                new UpdateProjectPaperRequest(RelevanceStatus.SELECTED, null, null));

        PaperDetailDto dto = paperService.updateProjectPaper(owner.getId(), project.getId(), paper.getId(),
                new UpdateProjectPaperRequest(null, ReadingStatus.READ, null));

        assertThat(dto.relevanceStatus()).isEqualTo(RelevanceStatus.SELECTED);
        assertThat(dto.readingStatus()).isEqualTo(ReadingStatus.READ);
        assertThat(dto.userNote()).isNull();
    }

    @Test
    @DisplayName("removeProjectPaper: gỡ khỏi dự án nhưng không xoá dòng papers")
    void removeProjectPaper_keepsPaperRow() {
        Paper paper = givenPaper();
        paperService.linkPaper(owner.getId(), project.getId(), paper.getId());

        paperService.removeProjectPaper(owner.getId(), project.getId(), paper.getId());

        assertThat(paperService.list(owner.getId(), project.getId())).isEmpty();
        assertThat(paperRepository.findById(paper.getId())).isPresent();
    }

    @Test
    @DisplayName("addPaper: tạo paper mới từ metadata và gắn vào dự án")
    void addPaper_createsPaperAndLink() {
        PaperDetailDto dto = paperService.addPaper(owner.getId(), project.getId(), new AddPaperRequest(
                "Deep Learning", "10.1000/xyz", "Trừu tượng", 2020, "ICML", "https://example.org", "openalex",
                "W999", List.of("Nguyễn")));

        assertThat(dto.paper().title()).isEqualTo("Deep Learning");
        assertThat(dto.paper().authors()).containsExactly("Nguyễn");
        assertThat(paperService.list(owner.getId(), project.getId())).hasSize(1);
    }

    @Test
    @DisplayName("upsertFromMetadata: tạo paper mới kèm citation count và authors")
    void upsertFromMetadata_createsNewPaper() {
        PaperMetadata metadata = new PaperMetadata("openalex", "W42", "Bài mới", List.of("A", "B"), 2024,
                "ICML", "10.1000/new", "https://example.org/new", "Tóm tắt", 17, "{\"cited_by_count\":17}");

        Paper paper = paperService.upsertFromMetadata(metadata);

        assertThat(paper.getId()).isNotNull();
        assertThat(paper.getTitle()).isEqualTo("Bài mới");
        assertThat(paper.getCitationCount()).isEqualTo(17);
        assertThat(paper.getSourceProvider()).isEqualTo("openalex");
        assertThat(paper.getAuthors()).contains("A", "B");
    }

    @Test
    @DisplayName("upsertFromMetadata: DOI không phân biệt hoa thường thì tái dùng paper cũ")
    void upsertFromMetadata_reusesExistingByDoiIgnoreCase() {
        Paper existing = givenPaper();
        PaperMetadata metadata = new PaperMetadata("openalex", "W-other", "Tên khác", List.of(), 2017,
                null, "10.5555/3295222.3295349", null, null, null, null);

        Paper paper = paperService.upsertFromMetadata(metadata);

        assertThat(paper.getId()).isEqualTo(existing.getId());
        assertThat(paperRepository.findAll()).hasSize(1);
    }

    @Test
    @DisplayName("findPaper: paper không tồn tại thì báo lỗi 404")
    void findPaper_failsWhenMissing() {
        assertThatThrownBy(() -> paperService.findPaper(UUID.randomUUID()))
                .isInstanceOf(ResourceNotFoundException.class);
    }
}
