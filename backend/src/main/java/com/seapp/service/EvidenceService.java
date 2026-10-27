package com.seapp.service;

import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.stereotype.Service;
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
import com.seapp.entity.DirectionEvidence;
import com.seapp.entity.DocumentChunk;
import com.seapp.entity.Evidence;
import com.seapp.entity.GapEvidence;
import com.seapp.entity.Paper;
import com.seapp.entity.ProjectDocument;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.RelationType;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.mapper.EvidenceMapper;
import com.seapp.repository.DirectionEvidenceRepository;
import com.seapp.repository.DocumentChunkRepository;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.GapEvidenceRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProjectDocumentRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;

import jakarta.persistence.criteria.Predicate;
import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class EvidenceService {

    private final EvidenceRepository evidenceRepository;
    private final GapEvidenceRepository gapEvidenceRepository;
    private final DirectionEvidenceRepository directionEvidenceRepository;
    private final ResearchGapRepository gapRepository;
    private final ResearchDirectionRepository directionRepository;
    private final PaperRepository paperRepository;
    private final ProjectDocumentRepository documentRepository;
    private final DocumentChunkRepository chunkRepository;
    private final ProjectAccessService projectAccess;
    private final EvidenceMapper mapper;

    @Transactional(readOnly = true)
    public Page<EvidenceSummaryDto> list(UUID userId, UUID projectId, EvidenceFilterCriteria criteria, Pageable pageable) {
        projectAccess.requireOwned(userId, projectId);
        Specification<Evidence> spec = buildSpecification(projectId, criteria);
        Page<Evidence> page = evidenceRepository.findAll(spec, pageable);

        if (page.isEmpty()) {
            return Page.empty(pageable);
        }

        List<UUID> evidenceIds = page.getContent().stream().map(Evidence::getId).toList();
        Map<UUID, Long> gapCounts = gapEvidenceRepository.findByEvidenceIdIn(evidenceIds).stream()
                .collect(Collectors.groupingBy(ge -> ge.getEvidence().getId(), Collectors.counting()));
        Map<UUID, Long> directionCounts = directionEvidenceRepository.findByEvidenceIdIn(evidenceIds).stream()
                .collect(Collectors.groupingBy(de -> de.getEvidence().getId(), Collectors.counting()));

        return page.map(e -> mapper.toSummaryDto(
                e,
                gapCounts.getOrDefault(e.getId(), 0L).intValue(),
                directionCounts.getOrDefault(e.getId(), 0L).intValue()
        ));
    }

    @Transactional(readOnly = true)
    public EvidenceDetailDto getDetail(UUID userId, UUID projectId, UUID evidenceId) {
        projectAccess.requireOwned(userId, projectId);
        Evidence e = requireEvidence(projectId, evidenceId);
        List<GapEvidenceLinkDto> gapLinks = gapEvidenceRepository.findByEvidenceId(evidenceId).stream()
                .map(mapper::toGapLinkDto)
                .toList();
        List<DirectionEvidenceLinkDto> directionLinks = directionEvidenceRepository.findByEvidenceId(evidenceId).stream()
                .map(mapper::toDirectionLinkDto)
                .toList();
        return mapper.toDetailDto(e, gapLinks, directionLinks);
    }

    @Transactional
    public EvidenceDetailDto createManual(UUID userId, UUID projectId, CreateEvidenceRequest request) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);

        Paper paper = null;
        if (request.paperId() != null) {
            paper = paperRepository.findById(request.paperId())
                    .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy bài báo: " + request.paperId()));
        }

        ProjectDocument document = null;
        if (request.documentId() != null) {
            document = documentRepository.findById(request.documentId())
                    .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy tài liệu: " + request.documentId()));
        }

        DocumentChunk chunk = null;
        if (request.chunkId() != null) {
            chunk = chunkRepository.findById(request.chunkId())
                    .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy chunk: " + request.chunkId()));
        }

        Evidence evidence = Evidence.builder()
                .project(project)
                .paper(paper)
                .document(document)
                .chunk(chunk)
                .evidenceText(request.evidenceText().strip())
                .sourceLocation(mapper.toJson(request.sourceLocation()))
                .evidenceType(request.evidenceType())
                .originType(EvidenceOrigin.USER)
                .verificationStatus(EvidenceVerificationStatus.VERIFIED)
                .confidenceScore(BigDecimal.ONE)
                .build();

        evidence = evidenceRepository.save(evidence);
        return mapper.toDetailDto(evidence, List.of(), List.of());
    }

    @Transactional
    public EvidenceDetailDto update(UUID userId, UUID projectId, UUID evidenceId, UpdateEvidenceRequest request) {
        projectAccess.requireOwned(userId, projectId);
        Evidence evidence = requireEvidence(projectId, evidenceId);

        evidence.setEvidenceText(request.evidenceText().strip());
        evidence.setEvidenceType(request.evidenceType());
        if (request.sourceLocation() != null) {
            evidence.setSourceLocation(mapper.toJson(request.sourceLocation()));
        }

        evidence = evidenceRepository.save(evidence);
        return getDetail(userId, projectId, evidenceId);
    }

    @Transactional
    public EvidenceDetailDto verify(UUID userId, UUID projectId, UUID evidenceId, VerifyEvidenceRequest request) {
        projectAccess.requireOwned(userId, projectId);
        Evidence evidence = requireEvidence(projectId, evidenceId);

        evidence.setVerificationStatus(request.status());
        if (request.confidenceScore() != null) {
            evidence.setConfidenceScore(request.confidenceScore());
        }

        evidence = evidenceRepository.save(evidence);
        return getDetail(userId, projectId, evidenceId);
    }

    @Transactional
    public void delete(UUID userId, UUID projectId, UUID evidenceId) {
        projectAccess.requireOwned(userId, projectId);
        Evidence evidence = requireEvidence(projectId, evidenceId);
        evidenceRepository.delete(evidence);
    }

    @Transactional(readOnly = true)
    public EvidenceStatsDto getStats(UUID userId, UUID projectId) {
        projectAccess.requireOwned(userId, projectId);
        long total = evidenceRepository.countByProjectId(projectId);

        Map<EvidenceVerificationStatus, Long> byStatus = new EnumMap<>(EvidenceVerificationStatus.class);
        for (EvidenceVerificationStatus s : EvidenceVerificationStatus.values()) {
            byStatus.put(s, 0L);
        }
        for (Object[] row : evidenceRepository.countGroupedByStatus(projectId)) {
            EvidenceVerificationStatus status = (EvidenceVerificationStatus) row[0];
            Long count = (Long) row[1];
            byStatus.put(status, count);
        }

        Map<EvidenceType, Long> byType = new EnumMap<>(EvidenceType.class);
        for (EvidenceType t : EvidenceType.values()) {
            byType.put(t, 0L);
        }
        for (Object[] row : evidenceRepository.countGroupedByType(projectId)) {
            EvidenceType type = (EvidenceType) row[0];
            Long count = (Long) row[1];
            byType.put(type, count);
        }

        return new EvidenceStatsDto(total, byStatus, byType);
    }

    @Transactional
    public GapEvidenceLinkDto linkToGap(UUID userId, UUID projectId, UUID gapId, LinkEvidenceRequest request) {
        projectAccess.requireOwned(userId, projectId);
        ResearchGap gap = gapRepository.findById(gapId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy research gap: " + gapId));
        if (!gap.getProject().getId().equals(projectId)) {
            throw new IllegalArgumentException("Gap không thuộc dự án này");
        }

        Evidence evidence = requireEvidence(projectId, request.evidenceId());

        if (gapEvidenceRepository.existsByGapIdAndEvidenceIdAndRelationshipType(gapId, request.evidenceId(), request.relationshipType())) {
            throw new IllegalArgumentException("Bằng chứng này đã được liên kết với gap với quan hệ " + request.relationshipType());
        }

        GapEvidence ge = GapEvidence.builder()
                .gap(gap)
                .evidence(evidence)
                .relationshipType(request.relationshipType())
                .explanation(request.explanation() != null ? request.explanation().strip() : null)
                .build();

        ge = gapEvidenceRepository.save(ge);
        return mapper.toGapLinkDto(ge);
    }

    @Transactional
    public void unlinkFromGap(UUID userId, UUID projectId, UUID gapId, UUID evidenceId, RelationType relationType) {
        projectAccess.requireOwned(userId, projectId);
        ResearchGap gap = gapRepository.findById(gapId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy research gap: " + gapId));
        if (!gap.getProject().getId().equals(projectId)) {
            throw new IllegalArgumentException("Gap không thuộc dự án này");
        }
        gapEvidenceRepository.deleteByGapIdAndEvidenceIdAndRelationshipType(gapId, evidenceId, relationType);
    }

    @Transactional(readOnly = true)
    public List<GapEvidenceLinkDto> getGapEvidences(UUID userId, UUID projectId, UUID gapId) {
        projectAccess.requireOwned(userId, projectId);
        ResearchGap gap = gapRepository.findById(gapId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy research gap: " + gapId));
        if (!gap.getProject().getId().equals(projectId)) {
            throw new IllegalArgumentException("Gap không thuộc dự án này");
        }
        return gapEvidenceRepository.findByGapId(gapId).stream()
                .map(mapper::toGapLinkDto)
                .toList();
    }

    @Transactional
    public DirectionEvidenceLinkDto linkToDirection(UUID userId, UUID projectId, UUID directionId, LinkEvidenceRequest request) {
        projectAccess.requireOwned(userId, projectId);
        ResearchDirection direction = directionRepository.findById(directionId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy research direction: " + directionId));
        if (!direction.getProject().getId().equals(projectId)) {
            throw new IllegalArgumentException("Direction không thuộc dự án này");
        }

        Evidence evidence = requireEvidence(projectId, request.evidenceId());

        if (directionEvidenceRepository.existsByDirectionIdAndEvidenceIdAndRelationshipType(directionId, request.evidenceId(), request.relationshipType())) {
            throw new IllegalArgumentException("Bằng chứng này đã được liên kết với direction với quan hệ " + request.relationshipType());
        }

        DirectionEvidence de = DirectionEvidence.builder()
                .direction(direction)
                .evidence(evidence)
                .relationshipType(request.relationshipType())
                .explanation(request.explanation() != null ? request.explanation().strip() : null)
                .build();

        de = directionEvidenceRepository.save(de);
        return mapper.toDirectionLinkDto(de);
    }

    @Transactional
    public void unlinkFromDirection(UUID userId, UUID projectId, UUID directionId, UUID evidenceId, RelationType relationType) {
        projectAccess.requireOwned(userId, projectId);
        ResearchDirection direction = directionRepository.findById(directionId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy research direction: " + directionId));
        if (!direction.getProject().getId().equals(projectId)) {
            throw new IllegalArgumentException("Direction không thuộc dự án này");
        }
        directionEvidenceRepository.deleteByDirectionIdAndEvidenceIdAndRelationshipType(directionId, evidenceId, relationType);
    }

    @Transactional(readOnly = true)
    public List<DirectionEvidenceLinkDto> getDirectionEvidences(UUID userId, UUID projectId, UUID directionId) {
        projectAccess.requireOwned(userId, projectId);
        ResearchDirection direction = directionRepository.findById(directionId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy research direction: " + directionId));
        if (!direction.getProject().getId().equals(projectId)) {
            throw new IllegalArgumentException("Direction không thuộc dự án này");
        }
        return directionEvidenceRepository.findByDirectionId(directionId).stream()
                .map(mapper::toDirectionLinkDto)
                .toList();
    }

    private Evidence requireEvidence(UUID projectId, UUID evidenceId) {
        return evidenceRepository.findByIdAndProjectId(evidenceId, projectId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy bằng chứng: " + evidenceId));
    }

    private Specification<Evidence> buildSpecification(UUID projectId, EvidenceFilterCriteria criteria) {
        return (root, query, cb) -> {
            List<Predicate> predicates = new ArrayList<>();
            predicates.add(cb.equal(root.get("project").get("id"), projectId));

            if (criteria != null) {
                if (criteria.paperId() != null) {
                    predicates.add(cb.equal(root.get("paper").get("id"), criteria.paperId()));
                }
                if (criteria.evidenceType() != null) {
                    predicates.add(cb.equal(root.get("evidenceType"), criteria.evidenceType()));
                }
                if (criteria.originType() != null) {
                    predicates.add(cb.equal(root.get("originType"), criteria.originType()));
                }
                if (criteria.verificationStatus() != null) {
                    predicates.add(cb.equal(root.get("verificationStatus"), criteria.verificationStatus()));
                }
                if (criteria.search() != null && !criteria.search().isBlank()) {
                    String pattern = "%" + criteria.search().trim().toLowerCase() + "%";
                    predicates.add(cb.like(cb.lower(root.get("evidenceText")), pattern));
                }
            }
            return cb.and(predicates.toArray(new Predicate[0]));
        };
    }
}
