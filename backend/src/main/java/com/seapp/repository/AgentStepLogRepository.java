package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.seapp.entity.AgentStepLog;

@Repository
public interface AgentStepLogRepository extends JpaRepository<AgentStepLog, UUID> {

    List<AgentStepLog> findByAgentRunIdOrderByStepOrderAsc(UUID agentRunId);

    List<AgentStepLog> findByAgentRunIdInOrderByStepOrderAsc(java.util.Collection<UUID> agentRunIds);

    Optional<AgentStepLog> findByAgentRunIdAndStepOrder(UUID agentRunId, int stepOrder);

    void deleteByAgentRunId(UUID agentRunId);
}
