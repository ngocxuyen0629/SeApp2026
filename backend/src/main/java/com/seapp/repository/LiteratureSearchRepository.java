package com.seapp.repository;

import com.seapp.entity.LiteratureSearch;
import com.seapp.enums.SearchStatus;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

public interface LiteratureSearchRepository extends JpaRepository<LiteratureSearch, UUID> {
    List<LiteratureSearch> findByProjectIdOrderByCreatedAtDesc(UUID projectId);
    Optional<LiteratureSearch> findByProjectIdAndAfterClarificationTrue(UUID projectId);
    Optional<LiteratureSearch> findByIdAndProjectIdAndStatus(UUID id, UUID projectId, SearchStatus status);

}
