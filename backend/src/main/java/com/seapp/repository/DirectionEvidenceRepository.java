package com.seapp.repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import com.seapp.entity.DirectionEvidence;
import com.seapp.enums.RelationType;

public interface DirectionEvidenceRepository extends JpaRepository<DirectionEvidence, UUID> {
    List<DirectionEvidence> findByDirectionId(UUID directionId);

    List<DirectionEvidence> findByEvidenceId(UUID evidenceId);

    List<DirectionEvidence> findByEvidenceIdIn(Collection<UUID> evidenceIds);

    Optional<DirectionEvidence> findByDirectionIdAndEvidenceIdAndRelationshipType(UUID directionId, UUID evidenceId, RelationType relationshipType);

    boolean existsByDirectionIdAndEvidenceIdAndRelationshipType(UUID directionId, UUID evidenceId, RelationType relationshipType);

    void deleteByDirectionIdAndEvidenceIdAndRelationshipType(UUID directionId, UUID evidenceId, RelationType relationshipType);

    int countByEvidenceId(UUID evidenceId);
}
