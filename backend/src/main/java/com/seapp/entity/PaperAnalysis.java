package com.seapp.entity;

import com.seapp.enums.AnalysisScope;
import com.seapp.enums.ExtractionStatus;
import com.seapp.enums.ReviewStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.UuidGenerator;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(
    name = "paper_analyses",
    uniqueConstraints = @UniqueConstraint(columnNames = {"project_id", "paper_id", "version"})
)
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class PaperAnalysis {

    @Id
    @UuidGenerator
    @Column(name = "id", updatable = false, nullable = false)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "project_id", nullable = false)
    private ResearchProject project;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "paper_id", nullable = false)
    private Paper paper;

    @Builder.Default
    @Column(name = "version", nullable = false)
    private int version = 1;

    @Column(name = "source_pdf_sha256", updatable = false, length = 64)
    private String sourcePdfSha256;

    @Column(name = "research_problem", columnDefinition = "TEXT")
    private String researchProblem;

    @Column(name = "research_objective", columnDefinition = "TEXT")
    private String researchObjective;

    @Column(name = "target_context", columnDefinition = "TEXT")
    private String targetContext;

    @Column(name = "methodology", columnDefinition = "TEXT")
    private String methodology;

    @Column(name = "dataset_or_sample", columnDefinition = "TEXT")
    private String datasetOrSample;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "evaluation_metrics", columnDefinition = "jsonb")
    private String evaluationMetrics;

    @Column(name = "main_findings", columnDefinition = "TEXT")
    private String mainFindings;

    @Column(name = "limitations", columnDefinition = "TEXT")
    private String limitations;

    @Column(name = "future_work", columnDefinition = "TEXT")
    private String futureWork;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "matrix_data", columnDefinition = "jsonb")
    private String matrixData;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "extraction_status", nullable = false, length = 20)
    private ExtractionStatus extractionStatus = ExtractionStatus.PENDING;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "review_status", nullable = false, length = 20)
    private ReviewStatus reviewStatus = ReviewStatus.PENDING;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "analysis_scope", nullable = false, length = 20)
    private AnalysisScope analysisScope = AnalysisScope.ABSTRACT;

    @Column(name = "confidence_score", precision = 5, scale = 4)
    private BigDecimal confidenceScore;

    @Builder.Default
    @Column(name = "created_by", nullable = false, length = 20)
    private String createdBy = "AI";

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @PrePersist
    protected void onCreate() {
        if (this.createdAt == null) {
            this.createdAt = Instant.now();
        }
    }
}
