package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import com.seapp.entity.GapVerificationSnapshot;

public interface GapVerificationSnapshotRepository extends JpaRepository<GapVerificationSnapshot, UUID> {
    List<GapVerificationSnapshot> findByGapIdAndStatus(UUID gapId, String status);
    Optional<GapVerificationSnapshot> findFirstByGapIdAndStatusOrderByStartedAtDesc(UUID gapId, String status);
}
