package com.seapp.repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.domain.Specification;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.JpaSpecificationExecutor;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import com.seapp.entity.Evidence;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;

public interface EvidenceRepository extends JpaRepository<Evidence, UUID>, JpaSpecificationExecutor<Evidence> {

    List<Evidence> findByPaperAnalysisIdIn(Collection<UUID> analysisIds);

    Optional<Evidence> findByIdAndProjectId(UUID id, UUID projectId);

    List<Evidence> findByProjectId(UUID projectId);

    List<Evidence> findByProjectIdAndPaperId(UUID projectId, UUID paperId);

    long countByProjectId(UUID projectId);

    long countByProjectIdAndVerificationStatus(UUID projectId, EvidenceVerificationStatus verificationStatus);

    long countByProjectIdAndEvidenceType(UUID projectId, EvidenceType evidenceType);

    @Query("SELECT e.verificationStatus, COUNT(e) FROM Evidence e WHERE e.project.id = :projectId GROUP BY e.verificationStatus")
    List<Object[]> countGroupedByStatus(@Param("projectId") UUID projectId);

    @Query("SELECT e.evidenceType, COUNT(e) FROM Evidence e WHERE e.project.id = :projectId GROUP BY e.evidenceType")
    List<Object[]> countGroupedByType(@Param("projectId") UUID projectId);
}
