package com.seapp.repository;

import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import com.seapp.entity.ResearchProject;

public interface ResearchProjectRepository extends JpaRepository<ResearchProject, UUID> {
    Optional<ResearchProject> findByIdAndUserId(UUID id, UUID userId);
}
