package com.seapp.repository;

import com.seapp.entity.LiteratureSearchResult;
import org.springframework.data.jpa.repository.JpaRepository;

import java.util.List;
import java.util.Set;
import java.util.UUID;

public interface LiteratureSearchResultRepository extends JpaRepository<LiteratureSearchResult, LiteratureSearchResult.LiteratureSearchResultId> {
    List<LiteratureSearchResult> findBySearchId(UUID searchId);

    List<LiteratureSearchResult> findBySearch_IdAndPaper_IdIn(UUID searchId, Set<UUID> paperIds);

    List<LiteratureSearchResult> findBySearch_IdOrderByRankPositionAsc(UUID searchId);

    boolean existsBySearch_Project_IdAndPaper_Id(UUID projectId, UUID paperId);
}
