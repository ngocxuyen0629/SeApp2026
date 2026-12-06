package com.seapp.entity;

import java.time.Instant;
import java.util.UUID;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import lombok.Builder;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.AllArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.UuidGenerator;

@Entity
@Table(name = "project_paper_pdfs", uniqueConstraints = @UniqueConstraint(
        name = "uq_project_paper_pdf", columnNames = {"project_id", "sha256", "benchmark_key"}))
@Getter
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class ProjectPaperPdf {
    @Id
    @UuidGenerator
    private UUID id;

    @Column(nullable = false, updatable = false)
    private UUID projectId;

    @Column(nullable = false, updatable = false, length = 64)
    private String sha256;

    @Column(nullable = false, updatable = false, length = 255)
    private String benchmarkKey;

    @Column(nullable = false, updatable = false, columnDefinition = "bytea")
    private byte[] pdf;

    @Column(updatable = false, columnDefinition = "text")
    private String fullText;

    @Column(nullable = false, updatable = false, length = 32)
    private String readStatus;

    @Column(nullable = false, updatable = false, columnDefinition = "text")
    private String evidence;

    @Column(nullable = false, updatable = false, columnDefinition = "text")
    private String reviewReasons;

    @Setter
    @Column(nullable = false, columnDefinition = "text")
    private String title;

    @Column(updatable = false)
    private String doi;

    @Column(updatable = false)
    private String arxivId;

    @Setter
    private UUID paperId;

    @Setter
    private Instant confirmedAt;

    @Column(nullable = false, updatable = false)
    private Instant createdAt;
}
