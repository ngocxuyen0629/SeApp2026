package com.seapp.repository;

import com.seapp.entity.ResearchProject;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.UUID;

public interface ResearchProjectRepository extends JpaRepository<ResearchProject, UUID> {
    List<ResearchProject> findByUserIdOrderByCreatedAtDesc(UUID userId);
}