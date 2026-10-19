package com.seapp.repository;

import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import com.seapp.entity.Paper;

public interface PaperRepository extends JpaRepository<Paper, UUID> {
    Optional<Paper> findByDoiIgnoreCase(String doi);

    Optional<Paper> findBySourceProviderAndExternalId(String sourceProvider, String externalId);
}
