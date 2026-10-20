package com.seapp.repository;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.entity.Evidence;
import com.seapp.entity.LiteratureSearch;
import com.seapp.entity.LiteratureSearchResult;
import com.seapp.entity.Paper;
import com.seapp.entity.PaperAnalysis;
import com.seapp.entity.ProblemProfile;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.SearchStatus;
import com.seapp.enums.UserRole;

/**
 * Test cho cac truy van dac biet cua repository (khong phai ten method mac dinh).
 */
@SpringBootTest
@Transactional
class RepositoryQueryTest {

    @Autowired
    private UserRepository userRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private PaperRepository paperRepository;

    @Autowired
    private ProjectPaperRepository projectPaperRepository;

    @Autowired
    private PaperAnalysisRepository analysisRepository;

    @Autowired
    private EvidenceRepository evidenceRepository;

    @Autowired
    private LiteratureSearchRepository searchRepository;

    @Autowired
    private LiteratureSearchResultRepository searchResultRepository;

    @Autowired
    private ProblemProfileRepository profileRepository;

    private User owner;
    private ResearchProject project;

    @BeforeEach
    void setUp() {
        owner = userRepository.save(User.builder()
                .email("owner-" + UUID.randomUUID() + "@seapp.dev")
                .password("hash")
                .displayName("Owner")
                .role(UserRole.USER)
                .build());
        project = projectRepository.save(ResearchProject.builder()
                .user(owner)
                .title("Dự án")
                .originalIdea("Ý tưởng")
                .build());
    }

    @Test
    @DisplayName("UserRepository: findByEmail va existsByEmail")
    void userRepository_findsByEmail() {
        assertThat(userRepository.findByEmail(owner.getEmail())).isPresent();
        assertThat(userRepository.findByEmail("khong-ton-tai@seapp.dev")).isEmpty();
        assertThat(userRepository.existsByEmail(owner.getEmail())).isTrue();
        assertThat(userRepository.existsByEmail("khong-ton-tai@seapp.dev")).isFalse();
    }

    @Test
    @DisplayName("ResearchProjectRepository: findByIdAndUserId chi tra ve du an cua chu")
    void researchProjectRepository_scopesToOwner() {
        assertThat(projectRepository.findByIdAndUserId(project.getId(), owner.getId())).isPresent();
        assertThat(projectRepository.findByIdAndUserId(project.getId(), UUID.randomUUID())).isEmpty();
        assertThat(projectRepository.findByUserIdOrderByCreatedAtDesc(owner.getId())).hasSize(1);
    }

    @Test
    @DisplayName("PaperRepository: findByDoiIgnoreCase khong phan biet hoa thuong")
    void paperRepository_findsDoiIgnoreCase() {
        paperRepository.save(Paper.builder().title("Paper").doi("10.1000/ABC").build());

        assertThat(paperRepository.findByDoiIgnoreCase("10.1000/abc")).isPresent();
        assertThat(paperRepository.findByDoiIgnoreCase("10.1000/ABC")).isPresent();
        assertThat(paperRepository.findByDoiIgnoreCase("10.9999/xyz")).isEmpty();
    }

    @Test
    @DisplayName("PaperRepository: findBySourceProviderAndExternalId")
    void paperRepository_findsByProviderAndExternalId() {
        paperRepository.save(Paper.builder().title("Paper").sourceProvider("openalex").externalId("W1").build());

        assertThat(paperRepository.findBySourceProviderAndExternalId("openalex", "W1")).isPresent();
        assertThat(paperRepository.findBySourceProviderAndExternalId("openalex", "W2")).isEmpty();
    }

    @Test
    @DisplayName("ProjectPaperRepository: cac truy van theo du an")
    void projectPaperRepository_findsByProject() {
        Paper paper = paperRepository.save(Paper.builder().title("Paper").doi("10.1000/p1").build());
        ProjectPaper link = projectPaperRepository.save(ProjectPaper.builder()
                .project(project)
                .paper(paper)
                .build());

        assertThat(projectPaperRepository.findByProjectIdAndPaperId(project.getId(), paper.getId())).isPresent();
        assertThat(projectPaperRepository.findByProjectId(project.getId())).hasSize(1);
        assertThat(projectPaperRepository.findAllByProject(project.getId())).hasSize(1);
        assertThat(projectPaperRepository.existsByProjectIdAndPaperId(project.getId(), paper.getId())).isTrue();
        assertThat(projectPaperRepository.existsByProjectIdAndPaperId(project.getId(), UUID.randomUUID())).isFalse();
        assertThat(link.getRelevanceStatus()).isNotNull();
    }

    @Test
    @DisplayName("PaperAnalysisRepository: maxVersion va ban goc moi nhat")
    void paperAnalysisRepository_findsLatestVersion() {
        Paper paper = paperRepository.save(Paper.builder().title("Paper").doi("10.1000/a1").build());
        projectPaperRepository.save(ProjectPaper.builder().project(project).paper(paper).build());

        PaperAnalysis v1 = analysisRepository.save(PaperAnalysis.builder()
                .project(project)
                .paper(paper)
                .version(1)
                .build());
        analysisRepository.save(PaperAnalysis.builder()
                .project(project)
                .paper(paper)
                .version(2)
                .build());

        assertThat(analysisRepository.maxVersion(project.getId(), paper.getId())).isEqualTo(2);
        assertThat(analysisRepository.findFirstByProjectIdAndPaperIdOrderByVersionDesc(project.getId(), paper.getId()))
                .hasValueSatisfying(a -> assertThat(a.getVersion()).isEqualTo(2));
        assertThat(v1.getVersion()).isEqualTo(1);
    }

    @Test
    @DisplayName("EvidenceRepository: findByIdAndProjectId va findByPaperAnalysisIdIn")
    void evidenceRepository_scopesToProject() {
        Paper paper = paperRepository.save(Paper.builder().title("Paper").doi("10.1000/e1").build());
        projectPaperRepository.save(ProjectPaper.builder().project(project).paper(paper).build());
        PaperAnalysis analysis = analysisRepository.save(PaperAnalysis.builder()
                .project(project)
                .paper(paper)
                .version(1)
                .build());
        Evidence evidence = evidenceRepository.save(Evidence.builder()
                .project(project)
                .paper(paper)
                .paperAnalysis(analysis)
                .evidenceText("Trích dẫn")
                .evidenceType(EvidenceType.CONTEXTUAL_EVIDENCE)
                .originType(EvidenceOrigin.PAPER)
                .build());

        assertThat(evidenceRepository.findByIdAndProjectId(evidence.getId(), project.getId())).isPresent();
        assertThat(evidenceRepository.findByIdAndProjectId(evidence.getId(), UUID.randomUUID())).isEmpty();
        assertThat(evidenceRepository.findByPaperAnalysisIdIn(List.of(analysis.getId()))).hasSize(1);
        assertThat(evidenceRepository.findByPaperAnalysisIdIn(List.of(UUID.randomUUID()))).isEmpty();
    }

    @Test
    @DisplayName("LiteratureSearchRepository: sap xep theo ngay tao giam dan")
    void literatureSearchRepository_ordersByCreatedAtDesc() {
        LiteratureSearch first = searchRepository.save(LiteratureSearch.builder()
                .project(project)
                .provider("openalex")
                .queryText("q1")
                .status(SearchStatus.COMPLETED)
                .createdAt(java.time.Instant.now().minusSeconds(60))
                .build());
        LiteratureSearch second = searchRepository.save(LiteratureSearch.builder()
                .project(project)
                .provider("openalex")
                .queryText("q2")
                .status(SearchStatus.COMPLETED)
                .createdAt(java.time.Instant.now())
                .build());

        List<LiteratureSearch> found = searchRepository.findByProjectIdOrderByCreatedAtDesc(project.getId());

        assertThat(found).hasSize(2);
        assertThat(found.get(0).getId()).isEqualTo(second.getId());
        assertThat(found.get(1).getId()).isEqualTo(first.getId());
    }

    @Test
    @DisplayName("LiteratureSearchResultRepository: findBySearchId va findBySearch_Id")
    void literatureSearchResultRepository_findsBySearch() {
        LiteratureSearch search = searchRepository.save(LiteratureSearch.builder()
                .project(project)
                .provider("openalex")
                .queryText("q")
                .status(SearchStatus.COMPLETED)
                .build());
        Paper paper = paperRepository.save(Paper.builder().title("Paper").doi("10.1000/l1").build());
        searchResultRepository.save(LiteratureSearchResult.builder()
                .id(new LiteratureSearchResult.LiteratureSearchResultId(search.getId(), paper.getId()))
                .search(search)
                .paper(paper)
                .rankPosition(1)
                .build());

        assertThat(searchResultRepository.findBySearchId(search.getId())).hasSize(1);
        assertThat(searchResultRepository.findBySearch_Id(search.getId())).hasSize(1);
        assertThat(searchResultRepository.findBySearch_Id(UUID.randomUUID())).isEmpty();
    }

    @Test
    @DisplayName("ProblemProfileRepository: theo phien ban giam dan")
    void problemProfileRepository_ordersByVersionDesc() {
        profileRepository.save(ProblemProfile.builder()
                .project(project)
                .version(1)
                .profileData(Map.of("topic", "A"))
                .build());
        profileRepository.save(ProblemProfile.builder()
                .project(project)
                .version(2)
                .profileData(Map.of("topic", "B"))
                .build());

        List<ProblemProfile> profiles = profileRepository.findByProjectIdOrderByVersionDesc(project.getId());

        assertThat(profiles).hasSize(2);
        assertThat(profiles.get(0).getVersion()).isEqualTo(2);
        assertThat(profileRepository.findByProjectIdAndVersion(project.getId(), 1)).isPresent();
        assertThat(profileRepository.findByProjectIdAndVersion(project.getId(), 99)).isEmpty();
    }
}
