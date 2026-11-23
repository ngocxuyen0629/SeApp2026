package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.evidence.DirectionEvidenceLinkDto;
import com.seapp.dto.evidence.EvidenceDetailDto;
import com.seapp.dto.evidence.EvidenceFilterCriteria;
import com.seapp.dto.evidence.EvidenceStatsDto;
import com.seapp.dto.evidence.EvidenceSummaryDto;
import com.seapp.dto.evidence.GapEvidenceLinkDto;
import com.seapp.dto.evidence.VerifyEvidenceRequest;
import com.seapp.entity.DirectionEvidence;
import com.seapp.entity.Evidence;
import com.seapp.entity.GapEvidence;
import com.seapp.entity.Paper;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.User;
import com.seapp.enums.DirectionStatus;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.GapOrigin;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.ProjectStatus;
import com.seapp.enums.RelationType;
import com.seapp.enums.UserRole;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.DirectionEvidenceRepository;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.GapEvidenceRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchProjectRepository;
import com.seapp.repository.UserRepository;

@SpringBootTest
@Transactional
class EvidenceServiceTest {

    @Autowired
    private EvidenceService evidenceService;

    @Autowired
    private EvidenceRepository evidenceRepository;

    @Autowired
    private GapEvidenceRepository gapEvidenceRepository;

    @Autowired
    private DirectionEvidenceRepository directionEvidenceRepository;

    @Autowired
    private PaperRepository paperRepository;

    @Autowired
    private ResearchProjectRepository projectRepository;

    @Autowired
    private ResearchGapRepository gapRepository;

    @Autowired
    private ResearchDirectionRepository directionRepository;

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
                .password("secret-hash")
                .displayName("Project Owner")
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
                .title("LLM in Software Testing")
                .originalIdea("Investigating LLMs for unit testing")
                .status(ProjectStatus.ACTIVE)
                .build());

        paper = paperRepository.save(Paper.builder()
                .title("Automated Unit Test Generation with LLMs")
                .publicationYear(2025)
                .publicationVenue("ICSE")
                .build());
    }

    /** Evidence is created internally by the system during paper analysis, not via the user API. */
    private Evidence seedEvidence(String text, EvidenceType type, EvidenceVerificationStatus status) {
        return evidenceRepository.save(Evidence.builder()
                .project(project)
                .paper(paper)
                .evidenceText(text)
                .evidenceType(type)
                .originType(EvidenceOrigin.PAPER)
                .verificationStatus(status)
                .build());
    }

    @Test
    @DisplayName("Xem chi tiết bằng chứng do hệ thống trích xuất")
    void getDetail_returnsSystemEvidence() {
        Evidence ev = seedEvidence("Our model achieves 85% branch coverage on Defects4J.",
                EvidenceType.RESEARCH_FINDING, EvidenceVerificationStatus.UNVERIFIED);

        EvidenceDetailDto detail = evidenceService.getDetail(owner.getId(), project.getId(), ev.getId());

        assertThat(detail.id()).isEqualTo(ev.getId());
        assertThat(detail.evidenceText()).isEqualTo("Our model achieves 85% branch coverage on Defects4J.");
        assertThat(detail.evidenceType()).isEqualTo(EvidenceType.RESEARCH_FINDING);
        assertThat(detail.originType()).isEqualTo(EvidenceOrigin.PAPER);
        assertThat(detail.paperId()).isEqualTo(paper.getId());
        assertThat(detail.paperTitle()).isEqualTo(paper.getTitle());
    }

    @Test
    @DisplayName("Người lạ không thể xem bằng chứng trong dự án của người khác")
    void strangerCannotAccessProjectEvidence() {
        Evidence ev = seedEvidence("Sample evidence", EvidenceType.METHODOLOGY, EvidenceVerificationStatus.UNVERIFIED);

        assertThatThrownBy(() -> evidenceService.list(stranger.getId(), project.getId(), null, PageRequest.of(0, 10)))
                .isInstanceOf(ResourceNotFoundException.class);
        assertThatThrownBy(() -> evidenceService.getDetail(stranger.getId(), project.getId(), ev.getId()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("Lọc danh sách bằng chứng theo loại, trạng thái và từ khóa tìm kiếm")
    void listWithFilters() {
        seedEvidence("Defects4J dataset was used", EvidenceType.DATASET, EvidenceVerificationStatus.UNVERIFIED);
        Evidence ev2 = seedEvidence("Limited by prompt length restrictions", EvidenceType.AUTHOR_LIMITATION,
                EvidenceVerificationStatus.UNVERIFIED);

        // Đổi trạng thái ev2 thành NEEDS_REVIEW
        evidenceService.verify(owner.getId(), project.getId(), ev2.getId(),
                new VerifyEvidenceRequest(EvidenceVerificationStatus.NEEDS_REVIEW, BigDecimal.valueOf(0.7)));

        Page<EvidenceSummaryDto> datasetPage = evidenceService.list(
                owner.getId(), project.getId(),
                new EvidenceFilterCriteria(null, EvidenceType.DATASET, null, null, null),
                PageRequest.of(0, 10)
        );
        assertThat(datasetPage.getTotalElements()).isEqualTo(1);
        assertThat(datasetPage.getContent().get(0).evidenceType()).isEqualTo(EvidenceType.DATASET);

        Page<EvidenceSummaryDto> reviewPage = evidenceService.list(
                owner.getId(), project.getId(),
                new EvidenceFilterCriteria(null, null, null, EvidenceVerificationStatus.NEEDS_REVIEW, null),
                PageRequest.of(0, 10)
        );
        assertThat(reviewPage.getTotalElements()).isEqualTo(1);
        assertThat(reviewPage.getContent().get(0).id()).isEqualTo(ev2.getId());

        Page<EvidenceSummaryDto> searchPage = evidenceService.list(
                owner.getId(), project.getId(),
                new EvidenceFilterCriteria(null, null, null, null, "prompt"),
                PageRequest.of(0, 10)
        );
        assertThat(searchPage.getTotalElements()).isEqualTo(1);
        assertThat(searchPage.getContent().get(0).id()).isEqualTo(ev2.getId());
    }

    @Test
    @DisplayName("Xem bằng chứng liên kết với Research Gap")
    void gapEvidenceLinksAreReadable() {
        Evidence ev = seedEvidence("Small training dataset limitation", EvidenceType.AUTHOR_LIMITATION,
                EvidenceVerificationStatus.UNVERIFIED);

        ResearchGap gap = gapRepository.save(ResearchGap.builder()
                .project(project)
                .title("Lack of multi-language benchmark")
                .description("Most existing work only tests Java")
                .gapType(GapType.DATASET)
                .claimOrigin(GapOrigin.EXPLICIT_LIMITATION)
                .verificationStatus(GapVerificationStatus.PROPOSED)
                .build());

        gapEvidenceRepository.save(GapEvidence.builder()
                .gap(gap)
                .evidence(ev)
                .relationshipType(RelationType.SUPPORTING)
                .explanation("Directly mentions dataset constraint")
                .build());

        var links = evidenceService.getGapEvidences(owner.getId(), project.getId(), gap.getId());
        assertThat(links).hasSize(1);
        GapEvidenceLinkDto link = links.get(0);
        assertThat(link.relationshipType()).isEqualTo(RelationType.SUPPORTING);
        assertThat(link.explanation()).isEqualTo("Directly mentions dataset constraint");

        EvidenceDetailDto detail = evidenceService.getDetail(owner.getId(), project.getId(), ev.getId());
        assertThat(detail.gapLinks()).hasSize(1);
        assertThat(detail.gapLinks().get(0).gapTitle()).isEqualTo("Lack of multi-language benchmark");
    }

    @Test
    @DisplayName("Xem bằng chứng liên kết với Research Direction")
    void directionEvidenceLinksAreReadable() {
        Evidence ev = seedEvidence("Tree-sitter parser is robust", EvidenceType.METHODOLOGY,
                EvidenceVerificationStatus.UNVERIFIED);

        ResearchDirection dir = directionRepository.save(ResearchDirection.builder()
                .project(project)
                .title("AST-augmented LLM testing")
                .selectionStatus(DirectionStatus.PROPOSED)
                .build());

        directionEvidenceRepository.save(DirectionEvidence.builder()
                .direction(dir)
                .evidence(ev)
                .relationshipType(RelationType.SUPPORTING)
                .explanation("Validates parser methodology")
                .build());

        var links = evidenceService.getDirectionEvidences(owner.getId(), project.getId(), dir.getId());
        assertThat(links).hasSize(1);
        DirectionEvidenceLinkDto link = links.get(0);
        assertThat(link.relationshipType()).isEqualTo(RelationType.SUPPORTING);

        EvidenceDetailDto detail = evidenceService.getDetail(owner.getId(), project.getId(), ev.getId());
        assertThat(detail.directionLinks()).hasSize(1);
    }

    @Test
    @DisplayName("Thống kê số lượng bằng chứng theo trạng thái và theo loại")
    void getStats() {
        seedEvidence("Fact 1", EvidenceType.RESEARCH_FINDING, EvidenceVerificationStatus.VERIFIED);
        Evidence e2 = seedEvidence("Fact 2", EvidenceType.DATASET, EvidenceVerificationStatus.UNVERIFIED);

        evidenceService.verify(owner.getId(), project.getId(), e2.getId(),
                new VerifyEvidenceRequest(EvidenceVerificationStatus.NEEDS_REVIEW, null));

        EvidenceStatsDto stats = evidenceService.getStats(owner.getId(), project.getId());

        assertThat(stats.totalCount()).isEqualTo(2);
        assertThat(stats.byStatus().get(EvidenceVerificationStatus.VERIFIED)).isEqualTo(1);
        assertThat(stats.byStatus().get(EvidenceVerificationStatus.NEEDS_REVIEW)).isEqualTo(1);
        assertThat(stats.byType().get(EvidenceType.RESEARCH_FINDING)).isEqualTo(1);
        assertThat(stats.byType().get(EvidenceType.DATASET)).isEqualTo(1);
    }
}
