package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.seapp.entity.AgentRun;

@Repository
public interface AgentRunRepository extends JpaRepository<AgentRun, UUID> {

    Page<AgentRun> findByProjectIdOrderByCreatedAtDesc(UUID projectId, Pageable pageable);

    List<AgentRun> findByProjectId(UUID projectId);

    Optional<AgentRun> findByIdAndProjectId(UUID id, UUID projectId);

    int countByProjectId(UUID projectId);
}
