package com.seapp.repository;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

import com.seapp.entity.ProjectPaperPdf;
import jakarta.persistence.LockModeType;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;

public interface ProjectPaperPdfRepository extends JpaRepository<ProjectPaperPdf, UUID> {
    interface Snapshot {
        UUID getId();
        UUID getPaperId();
        String getTitle();
        String getDoi();
        String getArxivId();
        String getReadStatus();
        String getEvidence();
        String getReviewReasons();
        Instant getCreatedAt();
    }

    interface Revision {
        String getSha256();
    }

    interface Reading extends Revision {
        String getFullText();
    }

    interface FileContent {
        byte[] getPdf();
        UUID getPaperId();
        Instant getCreatedAt();
    }

    Optional<Snapshot> findByProjectIdAndSha256AndBenchmarkKey(UUID projectId, String sha256, String benchmarkKey);

    List<Snapshot> findByProjectIdOrderByCreatedAtDesc(UUID projectId);

    List<Snapshot> findByProjectIdAndBenchmarkKeyOrderByCreatedAtDesc(UUID projectId, String benchmarkKey);

    <T> Optional<T> findFirstByProjectIdAndPaperIdAndConfirmedAtIsNotNullAndFullTextIsNotNullOrderByConfirmedAtDescIdDesc(
            UUID projectId, UUID paperId, Class<T> type);

    boolean existsByProjectIdAndPaperIdAndConfirmedAtIsNotNull(UUID projectId, UUID paperId);

    Optional<Snapshot> findFirstByProjectIdAndSha256AndPaperIdIsNotNullOrderByConfirmedAtDescIdDesc(
            UUID projectId, String sha256);

    <T> Optional<T> findByIdAndProjectId(UUID id, UUID projectId, Class<T> type);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select upload from ProjectPaperPdf upload where upload.id = :id and upload.projectId = :projectId")
    Optional<ProjectPaperPdf> lockByIdAndProjectId(UUID id, UUID projectId);

    @Modifying
    @Query("""
            delete from ProjectPaperPdf upload where upload.projectId = :projectId
                and upload.sha256 = :sha256 and upload.benchmarkKey = :benchmarkKey
                and upload.confirmedAt is null and upload.createdAt <= :cutoff
            """)
    void deleteExpiredDuplicate(UUID projectId, String sha256, String benchmarkKey, Instant cutoff);

    @Modifying
    @Query("delete from ProjectPaperPdf upload where upload.confirmedAt is null and upload.createdAt <= :cutoff")
    int deleteExpired(Instant cutoff);
}
