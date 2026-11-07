package com.seapp.repository;

import com.seapp.entity.ProblemProfile;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface ProblemProfileRepository extends JpaRepository<ProblemProfile, UUID> {
    List<ProblemProfile> findByProjectIdOrderByVersionDesc(UUID projectId);

    Optional<ProblemProfile> findByProjectIdAndVersion(UUID projectId, int version);

    boolean existsByProjectId(UUID projectId);
}