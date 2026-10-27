package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import com.seapp.entity.PaperAnalysis;
import com.seapp.enums.ExtractionStatus;

public interface PaperAnalysisRepository extends JpaRepository<PaperAnalysis, UUID> {
    Optional<PaperAnalysis> findFirstByProjectIdAndPaperIdOrderByVersionDesc(UUID projectId, UUID paperId);

    @Query("select coalesce(max(a.version), 0) from PaperAnalysis a where a.project.id = :projectId and a.paper.id = :paperId")
    int maxVersion(@Param("projectId") UUID projectId, @Param("paperId") UUID paperId);

    boolean existsByProjectIdAndExtractionStatus(UUID projectId, ExtractionStatus extractionStatus);

    List<PaperAnalysis> findByProjectId(UUID projectId);
}

