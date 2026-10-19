package com.seapp.repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import com.seapp.entity.Evidence;

public interface EvidenceRepository extends JpaRepository<Evidence, UUID> {
    List<Evidence> findByPaperAnalysisIdIn(Collection<UUID> analysisIds);

    Optional<Evidence> findByIdAndProjectId(UUID id, UUID projectId);
}
