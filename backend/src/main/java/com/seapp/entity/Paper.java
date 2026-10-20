package com.seapp.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.UuidGenerator;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(
    name = "papers",
    uniqueConstraints = {
        @UniqueConstraint(name = "uq_paper_doi", columnNames = "doi"),
        @UniqueConstraint(name = "uq_paper_provider_external", columnNames = {"source_provider", "external_id"})
    }
)
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class Paper {

    @Id
    @UuidGenerator
    @Column(name = "id", updatable = false, nullable = false)
    private UUID id;

    @Column(name = "title", nullable = false, columnDefinition = "TEXT")
    private String title;

    @Column(name = "doi", length = 255, unique = true)
    private String doi;

    @Column(name = "abstract", columnDefinition = "TEXT")
    private String abstractText;

    @Column(name = "publication_year")
    private Integer publicationYear;

    @Column(name = "publication_venue", length = 500)
    private String publicationVenue;

    @Column(name = "citation_count")
    private Integer citationCount;

    @Column(name = "source_url", columnDefinition = "TEXT")
    private String sourceUrl;

    @Column(name = "source_provider", length = 100)
    private String sourceProvider;

    @Column(name = "external_id", length = 255)
    private String externalId;

    // Stored as JSONB - list of author objects
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "authors", columnDefinition = "jsonb")
    private String authors;

    // Flexible metadata map as JSONB
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "metadata", columnDefinition = "jsonb")
    private String metadata;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at")
    private Instant updatedAt;

    @PrePersist
    protected void onCreate() {
        if (this.createdAt == null) {
            this.createdAt = Instant.now();
        }
    }

    @PreUpdate
    protected void onUpdate() {
        this.updatedAt = Instant.now();
    }
}
