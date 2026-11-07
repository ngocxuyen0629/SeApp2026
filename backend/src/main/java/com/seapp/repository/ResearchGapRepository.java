package com.seapp.repository;

import java.util.Collection;
import java.util.List;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.seapp.entity.ResearchGap;
import com.seapp.enums.GapVerificationStatus;

@Repository
public interface ResearchGapRepository extends JpaRepository<ResearchGap, UUID> {

    List<ResearchGap> findByProjectId(UUID projectId);
    java.util.Optional<ResearchGap> findByIdAndProjectId(UUID id, UUID projectId);

    int countByProjectId(UUID projectId);

    boolean existsByProjectId(UUID projectId);

    boolean existsByProjectIdAndVerificationStatusIn(UUID projectId, Collection<GapVerificationStatus> statuses);

    boolean existsByProjectIdAndReviewedAtIsNotNull(UUID projectId);

    List<ResearchGap> findByProjectIdOrderByCreatedAtDesc(UUID projectId);
}

