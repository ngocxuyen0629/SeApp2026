package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.stereotype.Repository;

import com.seapp.entity.AgentRun;

@Repository
public interface AgentRunRepository extends JpaRepository<AgentRun, UUID> {

    Page<AgentRun> findByProjectIdOrderByCreatedAtDesc(UUID projectId, Pageable pageable);

    List<AgentRun> findByProjectId(UUID projectId);

    Optional<AgentRun> findByIdAndProjectId(UUID id, UUID projectId);

    @Query(value = """
            select * from agent_runs
            where project_id = :projectId and workflow_type = 'GAP_DISCOVERY' and status = 'COMPLETED'
              and input_reference ->> 'checkpoint' = :checkpoint
            order by completed_at desc limit 1
            """, nativeQuery = true)
    Optional<AgentRun> findCompletedGapCheckpoint(UUID projectId, String checkpoint);

    int countByProjectId(UUID projectId);
}
