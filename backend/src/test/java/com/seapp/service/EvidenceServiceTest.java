package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.math.BigDecimal;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.evidence.CreateEvidenceRequest;
import com.seapp.dto.evidence.DirectionEvidenceLinkDto;
import com.seapp.dto.evidence.EvidenceDetailDto;
import com.seapp.dto.evidence.EvidenceFilterCriteria;
import com.seapp.dto.evidence.EvidenceStatsDto;
import com.seapp.dto.evidence.EvidenceSummaryDto;
import com.seapp.dto.evidence.GapEvidenceLinkDto;
import com.seapp.dto.evidence.LinkEvidenceRequest;
import com.seapp.dto.evidence.UpdateEvidenceRequest;
import com.seapp.dto.evidence.VerifyEvidenceRequest;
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
import com.seapp.repository.EvidenceRepository;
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

    @Test
    @DisplayName("Tạo thủ công bằng chứng thành công với thông tin đầy đủ")
    void createManualEvidence_success() {
        CreateEvidenceRequest req = new CreateEvidenceRequest(
                paper.getId(),
                null,
                null,
                "Our model achieves 85% branch coverage on Defects4J.",
                Map.of("page", 5, "section", "Evaluation"),
                EvidenceType.RESEARCH_FINDING
        );

        EvidenceDetailDto created = evidenceService.createManual(owner.getId(), project.getId(), req);

        assertThat(created).isNotNull();
        assertThat(created.id()).isNotNull();
        assertThat(created.evidenceText()).isEqualTo("Our model achieves 85% branch coverage on Defects4J.");
        assertThat(created.evidenceType()).isEqualTo(EvidenceType.RESEARCH_FINDING);
        assertThat(created.originType()).isEqualTo(EvidenceOrigin.USER);
        assertThat(created.verificationStatus()).isEqualTo(EvidenceVerificationStatus.VERIFIED);
        assertThat(created.paperId()).isEqualTo(paper.getId());
        assertThat(created.paperTitle()).isEqualTo(paper.getTitle());
    }

    @Test
    @DisplayName("Người lạ không thể xem hoặc tạo bằng chứng trong dự án của người khác")
    void strangerCannotAccessProjectEvidence() {
        CreateEvidenceRequest req = new CreateEvidenceRequest(
                paper.getId(), null, null, "Sample evidence", Map.of(), EvidenceType.METHODOLOGY
        );

        assertThatThrownBy(() -> evidenceService.createManual(stranger.getId(), project.getId(), req))
                .isInstanceOf(ResourceNotFoundException.class);

        assertThatThrownBy(() -> evidenceService.list(stranger.getId(), project.getId(), null, PageRequest.of(0, 10)))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("Lọc danh sách bằng chứng theo loại, trạng thái và từ khóa tìm kiếm")
    void listWithFilters() {
        CreateEvidenceRequest req1 = new CreateEvidenceRequest(
                paper.getId(), null, null, "Defects4J dataset was used", Map.of(), EvidenceType.DATASET
        );
        CreateEvidenceRequest req2 = new CreateEvidenceRequest(
                paper.getId(), null, null, "Limited by prompt length restrictions", Map.of(), EvidenceType.AUTHOR_LIMITATION
        );
        evidenceService.createManual(owner.getId(), project.getId(), req1);
        EvidenceDetailDto dto2 = evidenceService.createManual(owner.getId(), project.getId(), req2);

        // Đổi trạng thái req2 thành NEEDS_REVIEW
        evidenceService.verify(owner.getId(), project.getId(), dto2.id(),
                new VerifyEvidenceRequest(EvidenceVerificationStatus.NEEDS_REVIEW, BigDecimal.valueOf(0.7)));

        // Lọc theo loại DATASET
        Page<EvidenceSummaryDto> datasetPage = evidenceService.list(
                owner.getId(), project.getId(),
                new EvidenceFilterCriteria(null, EvidenceType.DATASET, null, null, null),
                PageRequest.of(0, 10)
        );
        assertThat(datasetPage.getTotalElements()).isEqualTo(1);
        assertThat(datasetPage.getContent().get(0).evidenceType()).isEqualTo(EvidenceType.DATASET);

        // Lọc theo trạng thái NEEDS_REVIEW
        Page<EvidenceSummaryDto> reviewPage = evidenceService.list(
                owner.getId(), project.getId(),
                new EvidenceFilterCriteria(null, null, null, EvidenceVerificationStatus.NEEDS_REVIEW, null),
                PageRequest.of(0, 10)
        );
        assertThat(reviewPage.getTotalElements()).isEqualTo(1);
        assertThat(reviewPage.getContent().get(0).id()).isEqualTo(dto2.id());

        // Lọc theo từ khóa tìm kiếm "prompt"
        Page<EvidenceSummaryDto> searchPage = evidenceService.list(
                owner.getId(), project.getId(),
                new EvidenceFilterCriteria(null, null, null, null, "prompt"),
                PageRequest.of(0, 10)
        );
        assertThat(searchPage.getTotalElements()).isEqualTo(1);
        assertThat(searchPage.getContent().get(0).id()).isEqualTo(dto2.id());
    }

    @Test
    @DisplayName("Cập nhật nội dung và loại bằng chứng")
    void updateEvidence() {
        EvidenceDetailDto created = evidenceService.createManual(owner.getId(), project.getId(),
                new CreateEvidenceRequest(paper.getId(), null, null, "Old quote", Map.of(), EvidenceType.OTHER));

        EvidenceDetailDto updated = evidenceService.update(owner.getId(), project.getId(), created.id(),
                new UpdateEvidenceRequest("Updated improved quote", EvidenceType.METHODOLOGY, Map.of("location", "sec 3")));

        assertThat(updated.evidenceText()).isEqualTo("Updated improved quote");
        assertThat(updated.evidenceType()).isEqualTo(EvidenceType.METHODOLOGY);
    }

    @Test
    @DisplayName("Xóa bằng chứng thành công")
    void deleteEvidence() {
        EvidenceDetailDto created = evidenceService.createManual(owner.getId(), project.getId(),
                new CreateEvidenceRequest(paper.getId(), null, null, "To be deleted", Map.of(), EvidenceType.OTHER));

        evidenceService.delete(owner.getId(), project.getId(), created.id());

        assertThatThrownBy(() -> evidenceService.getDetail(owner.getId(), project.getId(), created.id()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("Liên kết bằng chứng với Research Gap và gỡ liên kết")
    void linkAndUnlinkGapEvidence() {
        EvidenceDetailDto ev = evidenceService.createManual(owner.getId(), project.getId(),
                new CreateEvidenceRequest(paper.getId(), null, null, "Small training dataset limitation", Map.of(), EvidenceType.AUTHOR_LIMITATION));

        ResearchGap gap = gapRepository.save(ResearchGap.builder()
                .project(project)
                .title("Lack of multi-language benchmark")
                .description("Most existing work only tests Java")
                .gapType(GapType.DATASET)
                .claimOrigin(GapOrigin.EXPLICIT_LIMITATION)
                .verificationStatus(GapVerificationStatus.PROPOSED)
                .build());

        // Link
        GapEvidenceLinkDto link = evidenceService.linkToGap(owner.getId(), project.getId(), gap.getId(),
                new LinkEvidenceRequest(ev.id(), RelationType.SUPPORTING, "Directly mentions dataset constraint"));

        assertThat(link).isNotNull();
        assertThat(link.relationshipType()).isEqualTo(RelationType.SUPPORTING);
        assertThat(link.explanation()).isEqualTo("Directly mentions dataset constraint");

        // Xem chi tiết evidence có link tới gap
        EvidenceDetailDto detail = evidenceService.getDetail(owner.getId(), project.getId(), ev.id());
        assertThat(detail.gapLinks()).hasSize(1);
        assertThat(detail.gapLinks().get(0).gapTitle()).isEqualTo("Lack of multi-language benchmark");

        // Không cho phép duplicate link với cùng quan hệ
        assertThatThrownBy(() -> evidenceService.linkToGap(owner.getId(), project.getId(), gap.getId(),
                new LinkEvidenceRequest(ev.id(), RelationType.SUPPORTING, "Duplicate")))
                .isInstanceOf(IllegalArgumentException.class);

        // Unlink
        evidenceService.unlinkFromGap(owner.getId(), project.getId(), gap.getId(), ev.id(), RelationType.SUPPORTING);
        assertThat(evidenceService.getGapEvidences(owner.getId(), project.getId(), gap.getId())).isEmpty();
    }

    @Test
    @DisplayName("Liên kết bằng chứng với Research Direction và gỡ liên kết")
    void linkAndUnlinkDirectionEvidence() {
        EvidenceDetailDto ev = evidenceService.createManual(owner.getId(), project.getId(),
                new CreateEvidenceRequest(paper.getId(), null, null, "Tree-sitter parser is robust", Map.of(), EvidenceType.METHODOLOGY));

        ResearchDirection dir = directionRepository.save(ResearchDirection.builder()
                .project(project)
                .title("AST-augmented LLM testing")
                .selectionStatus(DirectionStatus.PROPOSED)
                .build());

        DirectionEvidenceLinkDto link = evidenceService.linkToDirection(owner.getId(), project.getId(), dir.getId(),
                new LinkEvidenceRequest(ev.id(), RelationType.SUPPORTING, "Validates parser methodology"));

        assertThat(link.relationshipType()).isEqualTo(RelationType.SUPPORTING);

        // Xem detail
        EvidenceDetailDto detail = evidenceService.getDetail(owner.getId(), project.getId(), ev.id());
        assertThat(detail.directionLinks()).hasSize(1);

        // Unlink
        evidenceService.unlinkFromDirection(owner.getId(), project.getId(), dir.getId(), ev.id(), RelationType.SUPPORTING);
        assertThat(evidenceService.getDirectionEvidences(owner.getId(), project.getId(), dir.getId())).isEmpty();
    }

    @Test
    @DisplayName("Thống kê số lượng bằng chứng theo trạng thái và theo loại")
    void getStats() {
        evidenceService.createManual(owner.getId(), project.getId(),
                new CreateEvidenceRequest(paper.getId(), null, null, "Fact 1", Map.of(), EvidenceType.RESEARCH_FINDING));
        EvidenceDetailDto e2 = evidenceService.createManual(owner.getId(), project.getId(),
                new CreateEvidenceRequest(paper.getId(), null, null, "Fact 2", Map.of(), EvidenceType.DATASET));

        evidenceService.verify(owner.getId(), project.getId(), e2.id(),
                new VerifyEvidenceRequest(EvidenceVerificationStatus.NEEDS_REVIEW, null));

        EvidenceStatsDto stats = evidenceService.getStats(owner.getId(), project.getId());

        assertThat(stats.totalCount()).isEqualTo(2);
        assertThat(stats.byStatus().get(EvidenceVerificationStatus.VERIFIED)).isEqualTo(1);
        assertThat(stats.byStatus().get(EvidenceVerificationStatus.NEEDS_REVIEW)).isEqualTo(1);
        assertThat(stats.byType().get(EvidenceType.RESEARCH_FINDING)).isEqualTo(1);
        assertThat(stats.byType().get(EvidenceType.DATASET)).isEqualTo(1);
    }
}
