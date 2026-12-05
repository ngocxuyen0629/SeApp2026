package com.seapp.repository;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import com.seapp.entity.ProjectPaperPdf;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ProjectPaperPdfRepository extends JpaRepository<ProjectPaperPdf, UUID> {
    interface Snapshot {
        UUID getId();
        UUID getPaperId();
        String getTitle();
    }

    interface Revision {
        String getSha256();
    }

    interface Reading extends Revision {
        String getFullText();
        byte[] getPdf();
    }

    interface FileContent {
        byte[] getPdf();
        UUID getPaperId();
    }

    List<Snapshot> findByProjectIdAndPaperIdIsNotNullOrderByCreatedAtDesc(UUID projectId);

    <T> Optional<T> findFirstByProjectIdAndPaperIdAndConfirmedAtIsNotNullOrderByConfirmedAtDescIdDesc(
            UUID projectId, UUID paperId, Class<T> type);

    Optional<Snapshot> findFirstByProjectIdAndSha256AndPaperIdIsNotNullOrderByConfirmedAtDescIdDesc(
            UUID projectId, String sha256);

    <T> Optional<T> findByIdAndProjectId(UUID id, UUID projectId, Class<T> type);

}
