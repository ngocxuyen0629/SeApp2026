package com.seapp.repository;

import java.util.List;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.seapp.entity.ResearchQuestion;

@Repository
public interface ResearchQuestionRepository extends JpaRepository<ResearchQuestion, UUID> {
    List<ResearchQuestion> findByGapId(UUID gapId);

    int countByProjectId(UUID projectId);
    List<ResearchQuestion> findByProjectId(UUID projectId);
    List<ResearchQuestion> findByGapIdIn(java.util.Collection<UUID> gapIds);
}
