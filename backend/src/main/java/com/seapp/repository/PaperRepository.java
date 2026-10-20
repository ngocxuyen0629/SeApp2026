package com.seapp.repository;

import java.util.Optional;
import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import com.seapp.entity.Paper;

public interface PaperRepository extends JpaRepository<Paper, UUID> {
    /** DOI lookup is case-insensitive; the literature providers are not consistent about DOI casing. */
    Optional<Paper> findByDoiIgnoreCase(String doi);

    Optional<Paper> findBySourceProviderAndExternalId(String sourceProvider, String externalId);
}
