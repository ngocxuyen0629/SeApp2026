package com.seapp.repository;

import com.seapp.entity.ProjectPaper;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProjectPaperRepository extends JpaRepository<ProjectPaper, UUID> {
    Optional<ProjectPaper> findByProjectIdAndPaperId(UUID projectId, UUID paperId);

    List<ProjectPaper> findByProjectId(UUID projectId);

    boolean existsByProjectIdAndPaperId(UUID projectId, UUID paperId);
}