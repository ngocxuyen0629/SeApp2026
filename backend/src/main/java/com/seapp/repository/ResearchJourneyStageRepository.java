package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.seapp.entity.ResearchJourneyStage;
import com.seapp.enums.JourneyStage;

@Repository
public interface ResearchJourneyStageRepository extends JpaRepository<ResearchJourneyStage, UUID> {

    List<ResearchJourneyStage> findByProjectId(UUID projectId);

    Optional<ResearchJourneyStage> findByProjectIdAndStage(UUID projectId, JourneyStage stage);

    boolean existsByProjectIdAndStage(UUID projectId, JourneyStage stage);

    void deleteByProjectId(UUID projectId);
}
