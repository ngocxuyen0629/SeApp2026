package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import com.seapp.entity.ResearchProject;

public interface ResearchProjectRepository extends JpaRepository<ResearchProject, UUID> {
    /** Returns the project only when it belongs to the given user. */
    Optional<ResearchProject> findByIdAndUserId(UUID id, UUID userId);

    List<ResearchProject> findByUserIdOrderByCreatedAtDesc(UUID userId);
}
