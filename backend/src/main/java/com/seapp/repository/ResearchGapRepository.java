package com.seapp.repository;

import java.util.List;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.stereotype.Repository;

import com.seapp.entity.ResearchGap;

@Repository
public interface ResearchGapRepository extends JpaRepository<ResearchGap, UUID> {

    List<ResearchGap> findByProjectId(UUID projectId);

    int countByProjectId(UUID projectId);
}
