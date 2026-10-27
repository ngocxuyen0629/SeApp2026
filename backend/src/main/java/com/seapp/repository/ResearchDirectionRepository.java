package com.seapp.repository;

import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;
import com.seapp.entity.ResearchDirection;

@Repository
public interface ResearchDirectionRepository extends JpaRepository<ResearchDirection, UUID> {
    List<ResearchDirection> findByProjectId(UUID projectId);

    int countByProjectId(UUID projectId);
}
