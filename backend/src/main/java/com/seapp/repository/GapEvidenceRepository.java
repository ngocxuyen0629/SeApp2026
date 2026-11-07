package com.seapp.repository;

import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import com.seapp.entity.GapEvidence;
import com.seapp.enums.RelationType;

public interface GapEvidenceRepository extends JpaRepository<GapEvidence, UUID> {
    List<GapEvidence> findByGapId(UUID gapId);
    List<GapEvidence> findByGapIdIn(Collection<UUID> gapIds);

    List<GapEvidence> findByEvidenceId(UUID evidenceId);

    List<GapEvidence> findByEvidenceIdIn(Collection<UUID> evidenceIds);

    Optional<GapEvidence> findByGapIdAndEvidenceIdAndRelationshipType(UUID gapId, UUID evidenceId, RelationType relationshipType);

    boolean existsByGapIdAndEvidenceIdAndRelationshipType(UUID gapId, UUID evidenceId, RelationType relationshipType);

    void deleteByGapIdAndEvidenceIdAndRelationshipType(UUID gapId, UUID evidenceId, RelationType relationshipType);

    int countByEvidenceId(UUID evidenceId);
}
