package com.seapp.service;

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

import com.seapp.dto.evidence.DirectionEvidenceLinkDto;
import com.seapp.dto.evidence.EvidenceDetailDto;
import com.seapp.dto.evidence.EvidenceFilterCriteria;
import com.seapp.dto.evidence.EvidenceStatsDto;
import com.seapp.dto.evidence.EvidenceSummaryDto;
import com.seapp.dto.evidence.GapEvidenceLinkDto;
import com.seapp.dto.evidence.VerifyEvidenceRequest;
import com.seapp.entity.Evidence;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.mapper.EvidenceMapper;
import com.seapp.repository.DirectionEvidenceRepository;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.GapEvidenceRepository;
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

    @Transactional(readOnly = true)
    public String citationPdfDigest(UUID userId, UUID projectId, UUID evidenceId) {
        projectAccess.requireOwned(userId, projectId);
        var location = mapper.parseLocation(requireEvidence(projectId, evidenceId).getSourceLocation());
        if (location.get("pdfSha256") instanceof String digest && digest.matches("[0-9a-f]{64}")) {
            return digest;
        }
        throw new ResourceNotFoundException("The analyzed PDF is unavailable.");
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

    @Transactional(readOnly = true)
    public List<GapEvidenceLinkDto> getGapEvidences(UUID userId, UUID projectId, UUID gapId) {
        projectAccess.requireOwned(userId, projectId);
        ResearchGap gap = gapRepository.findById(gapId)
                .orElseThrow(() -> new ResourceNotFoundException("Gap not found: " + gapId));
        if (!gap.getProject().getId().equals(projectId)) {
            throw new IllegalArgumentException("This gap does not belong to this project.");
        }
        return gapEvidenceRepository.findByGapId(gapId).stream()
                .map(mapper::toGapLinkDto)
                .toList();
    }

    @Transactional(readOnly = true)
    public List<DirectionEvidenceLinkDto> getDirectionEvidences(UUID userId, UUID projectId, UUID directionId) {
        projectAccess.requireOwned(userId, projectId);
        ResearchDirection direction = directionRepository.findById(directionId)
                .orElseThrow(() -> new ResourceNotFoundException("Direction not found: " + directionId));
        if (!direction.getProject().getId().equals(projectId)) {
            throw new IllegalArgumentException("This direction does not belong to this project.");
        }
        return directionEvidenceRepository.findByDirectionId(directionId).stream()
                .map(mapper::toDirectionLinkDto)
                .toList();
    }

    private Evidence requireEvidence(UUID projectId, UUID evidenceId) {
        return evidenceRepository.findByIdAndProjectId(evidenceId, projectId)
                .orElseThrow(() -> new ResourceNotFoundException("Evidence not found: " + evidenceId));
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
