package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import com.seapp.entity.WorkspaceChatTurn;

public interface WorkspaceChatTurnRepository extends JpaRepository<WorkspaceChatTurn, UUID> {
    Optional<WorkspaceChatTurn> findByProjectIdAndRequestId(UUID projectId, UUID requestId);
    Optional<WorkspaceChatTurn> findByIdAndProjectId(UUID id, UUID projectId);
    List<WorkspaceChatTurn> findByProjectIdOrderByCreatedAtAscIdAsc(UUID projectId);
}
