package com.seapp.repository;

import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;
import com.seapp.entity.ResearchDirection;
import com.seapp.enums.DirectionStatus;

@Repository
public interface ResearchDirectionRepository extends JpaRepository<ResearchDirection, UUID> {
    List<ResearchDirection> findByProjectId(UUID projectId);
    List<ResearchDirection> findByProjectIdOrderByCreatedAtDesc(UUID projectId);
    List<ResearchDirection> findByGapIdIn(java.util.Collection<UUID> gapIds);
    java.util.Optional<ResearchDirection> findByIdAndProjectId(UUID id, UUID projectId);

    List<ResearchDirection> findByGapId(UUID gapId);

    int countByProjectId(UUID projectId);

    boolean existsByProjectIdAndSelectionStatus(UUID projectId, DirectionStatus selectionStatus);

    List<ResearchDirection> findByProjectIdAndSelectionStatus(UUID projectId, DirectionStatus selectionStatus);
}

