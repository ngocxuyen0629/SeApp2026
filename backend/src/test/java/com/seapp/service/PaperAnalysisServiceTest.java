package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClientException;

import com.seapp.ai.AiPaperAnalysis;
import com.seapp.client.AiServiceClient;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.entity.Evidence;
import com.seapp.entity.Paper;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.AnalysisScope;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.UserRole;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.PaperAnalysisRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

/**
 * Integration test cho PaperAnalysisService: luồng AI trích xuất trường + bằng chứng.
 */
@SpringBootTest
@Transactional
class PaperAnalysisServiceTest {

    @MockitoBean
    private AiServiceClient aiClient;

    @Autowired
    private PaperAnalysisService analysisService;

    @Autowired
    private PaperAnalysisRepository analysisRepository;

    @Autowired
    private EvidenceRepository evidenceRepository;

    @Autowired
    private PaperRepository paperRepository;

    @Autowired
    private ProjectPaperRepository projectPaperRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private UserRepository userRepository;

    private User owner;
    private User stranger;
    private ResearchProject project;
    private Paper paper;

    @BeforeEach
    void setUp() {
        owner = userRepository.save(User.builder()
                .email("owner-" + UUID.randomUUID() + "@seapp.dev")
                .password("hash")
                .displayName("Owner")
                .role(UserRole.USER)
                .build());
        stranger = userRepository.save(User.builder()
                .email("stranger-" + UUID.randomUUID() + "@seapp.dev")
                .password("hash")
                .displayName("Stranger")
                .role(UserRole.USER)
                .build());
        project = projectRepository.save(ResearchProject.builder()
                .user(owner)
                .title("Dự án")
                .originalIdea("Ý tưởng")
                .build());
        paper = paperRepository.save(Paper.builder()
                .title("Attention Is All You Need")
                .abstractText("We propose the Transformer architecture.")
                .authors("[\"Vaswani\"]")
                .publicationYear(2017)
                .doi("10.5555/3295222.3295349")
                .build());
        projectPaperRepository.save(ProjectPaper.builder()
                .project(project)
                .paper(paper)
                .build());
    }

    private AiPaperAnalysis.Response response(Map<String, AiPaperAnalysis.Field> fields, Double confidence,
            String scope) {
        return new AiPaperAnalysis.Response(fields, confidence, scope);
    }

    private AiPaperAnalysis.Field field(String value, List<String> items, List<AiPaperAnalysis.Quote> evidence,
            Double confidence) {
        return new AiPaperAnalysis.Field(value, items, evidence, confidence);
    }

    @Test
    @DisplayName("analyze: lưu analysis + evidence và trả về ma trận trường")
    void analyze_storesAnalysisAndEvidence() {
        when(aiClient.analyzePaper(any())).thenReturn(response(Map.of(
                "research_problem", field("Nghiên cứu vấn đề hiệu quả mô hình", List.of(),
                        List.of(new AiPaperAnalysis.Quote("We propose the Transformer architecture.", "abstract")),
                        0.9d),
                "methodology", field("Kiểm thử trên WMT", List.of("WMT"),
                        List.of(new AiPaperAnalysis.Quote("We evaluate on WMT.", "section 5")), 0.8d),
                "limitations", field("Chỉ thử trên tiếng Anh", List.of(),
                        List.of(new AiPaperAnalysis.Quote("English only.", "abstract")), 0.7d)), 0.85d, "ABSTRACT"));

        PaperAnalysisDto dto = analysisService.analyze(owner.getId(), project.getId(), paper.getId());

        assertThat(dto.extractionStatus().name()).isEqualTo("COMPLETED");
        assertThat(dto.analysisScope().name()).isEqualTo(AnalysisScope.ABSTRACT.name());
        assertThat(dto.confidence()).isEqualByComparingTo("0.8500");
        assertThat(dto.fields().get("research_problem").value()).isEqualTo("Nghiên cứu vấn đề hiệu quả mô hình");
        assertThat(dto.fields().get("research_problem").reported()).isTrue();
        // Truong AI khong tra ve -> "Not Reported"
        assertThat(dto.fields().get("future_work").value()).isEqualTo("Not Reported");
        assertThat(dto.fields().get("future_work").reported()).isFalse();

        assertThat(analysisRepository.findAll()).hasSize(1);
        assertThat(evidenceRepository.findAll()).hasSize(3);
    }

    @Test
    @DisplayName("analyze: version tang dan theo tung lan chay")
    void analyze_incrementsVersion() {
        when(aiClient.analyzePaper(any())).thenReturn(response(Map.of(), 0.5d, "METADATA"));

        analysisService.analyze(owner.getId(), project.getId(), paper.getId());
        analysisService.analyze(owner.getId(), project.getId(), paper.getId());

        assertThat(analysisRepository.maxVersion(project.getId(), paper.getId())).isEqualTo(2);
    }

    @Test
    @DisplayName("analyze: loai bang chung duoc gan dung theo truong")
    void analyze_mapsEvidenceType() {
        when(aiClient.analyzePaper(any())).thenReturn(response(Map.of(
                "limitations", field("Hạn chế", List.of(), List.of(new AiPaperAnalysis.Quote("q1", "abstract")), 0.5d),
                "main_findings", field("Kết quả", List.of(), List.of(new AiPaperAnalysis.Quote("q2", "abstract")), 0.5d),
                "methodology", field("Phương pháp", List.of(), List.of(new AiPaperAnalysis.Quote("q3", "abstract")), 0.5d),
                "dataset_or_sample", field("Dữ liệu", List.of(),
                        List.of(new AiPaperAnalysis.Quote("q4", "abstract")), 0.5d),
                "future_work", field("Hướng nghiên cứu", List.of(),
                        List.of(new AiPaperAnalysis.Quote("q5", "abstract")), 0.5d)), 0.5d, "FULL_TEXT"));

        analysisService.analyze(owner.getId(), project.getId(), paper.getId());

        List<Evidence> evidence = evidenceRepository.findAll();
        assertThat(evidence).extracting(Evidence::getEvidenceType)
                .containsExactlyInAnyOrder(EvidenceType.AUTHOR_LIMITATION, EvidenceType.RESEARCH_FINDING,
                        EvidenceType.METHODOLOGY, EvidenceType.DATASET, EvidenceType.FUTURE_WORK);
    }

    @Test
    @DisplayName("analyze: gia tri 'unknown'/'n/a' duoc coi la chua bao cao")
    void analyze_treatsPlaceholdersAsNotReported() {
        when(aiClient.analyzePaper(any())).thenReturn(response(Map.of(
                "research_problem", field("unknown", List.of(), List.of(), 0.1d),
                "methodology", field("n/a", List.of(), List.of(), 0.1d)), 0.1d, "METADATA"));

        PaperAnalysisDto dto = analysisService.analyze(owner.getId(), project.getId(), paper.getId());

        assertThat(dto.fields().get("research_problem").reported()).isFalse();
        assertThat(dto.fields().get("methodology").reported()).isFalse();
    }

    @Test
    @DisplayName("analyze: do lon confidence duoc kem vao khoang 0..1")
    void analyze_clampsConfidence() {
        when(aiClient.analyzePaper(any())).thenReturn(response(Map.of(), 1.7d, "METADATA"));

        PaperAnalysisDto dto = analysisService.analyze(owner.getId(), project.getId(), paper.getId());

        assertThat(dto.confidence()).isEqualByComparingTo("1.0000");
    }

    @Test
    @DisplayName("analyze: AI service loi thi bao loi 502")
    void analyze_wrapsClientFailure() {
        when(aiClient.analyzePaper(any())).thenThrow(new RestClientException("connection refused"));

        assertThatThrownBy(() -> analysisService.analyze(owner.getId(), project.getId(), paper.getId()))
                .isInstanceOf(AiServiceException.class)
                .hasMessageContaining("connection refused");
    }

    @Test
    @DisplayName("analyze: AI service tra ve rong thi bao loi")
    void analyze_rejectsEmptyResponse() {
        when(aiClient.analyzePaper(any())).thenReturn(null);

        assertThatThrownBy(() -> analysisService.analyze(owner.getId(), project.getId(), paper.getId()))
                .isInstanceOf(AiServiceException.class);
    }

    @Test
    @DisplayName("analyze: nguoi khong so huu du an bi chan")
    void analyze_rejectsForeignUser() {
        when(aiClient.analyzePaper(any())).thenReturn(response(Map.of(), 0.5d, "METADATA"));

        assertThatThrownBy(() -> analysisService.analyze(stranger.getId(), project.getId(), paper.getId()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("analyze: bai bao khong thuoc du an bi chan")
    void analyze_rejectsForeignPaper() {
        when(aiClient.analyzePaper(any())).thenReturn(response(Map.of(), 0.5d, "METADATA"));

        assertThatThrownBy(() -> analysisService.analyze(owner.getId(), project.getId(), UUID.randomUUID()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("analyze: paper khong co abstract thi dung scope METADATA")
    void analyze_usesMetadataScopeWithoutAbstract() {
        Paper noAbstract = paperRepository.save(Paper.builder().title("Chỉ có metadata").doi("10.1000/meta").build());
        projectPaperRepository.save(ProjectPaper.builder().project(project).paper(noAbstract).build());
        when(aiClient.analyzePaper(any())).thenAnswer(invocation -> {
            AiPaperAnalysis.Request request = invocation.getArgument(0);
            assertThat(request.scope()).isEqualTo(AnalysisScope.METADATA.name());
            assertThat(request.allowFullText()).isTrue();
            return response(Map.of(), 0.4d, null);
        });

        PaperAnalysisDto dto = analysisService.analyze(owner.getId(), project.getId(), noAbstract.getId());

        assertThat(dto.analysisScope().name()).isEqualTo(AnalysisScope.METADATA.name());
    }
}
