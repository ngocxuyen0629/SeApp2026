package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

import com.seapp.entity.ProjectPaper;
import com.seapp.enums.RelevanceStatus;

public interface ProjectPaperRepository extends JpaRepository<ProjectPaper, UUID> {
    Optional<ProjectPaper> findByProjectIdAndPaperId(UUID projectId, UUID paperId);

    @Query("select pp from ProjectPaper pp join fetch pp.paper where pp.project.id = :projectId order by pp.addedAt desc")
    List<ProjectPaper> findAllByProject(@Param("projectId") UUID projectId);

    List<ProjectPaper> findByProjectId(UUID projectId);

    boolean existsByProjectIdAndPaperId(UUID projectId, UUID paperId);

    int countByProjectId(UUID projectId);

    int countByProjectIdAndRelevanceStatus(UUID projectId, RelevanceStatus relevanceStatus);

    boolean existsByProjectIdAndRelevanceStatus(UUID projectId, RelevanceStatus relevanceStatus);

    List<ProjectPaper> findByProjectIdAndRelevanceStatus(UUID projectId, RelevanceStatus relevanceStatus);
}

