package com.seapp.repository;

import com.seapp.entity.Paper;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.Optional;
import java.util.UUID;

public interface PaperRepository extends JpaRepository<Paper, UUID> {
    Optional<Paper> findByDoi(String doi);

    Optional<Paper> findBySourceProviderAndExternalId(String sourceProvider, String externalId);
}