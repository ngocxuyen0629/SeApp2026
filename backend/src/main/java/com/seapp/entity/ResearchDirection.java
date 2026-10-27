package com.seapp.entity;

import com.seapp.enums.DirectionStatus;
import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import lombok.*;
import org.hibernate.annotations.UuidGenerator;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "research_directions")
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class ResearchDirection {

    @Id
    @UuidGenerator
    @Column(name = "id", updatable = false, nullable = false)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "project_id", nullable = false)
    private ResearchProject project;

    // Nullable per schema (>?)
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "gap_id")
    private ResearchGap gap;

    // Nullable per schema (>?)
    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "research_question_id")
    private ResearchQuestion researchQuestion;

    @Column(name = "title", nullable = false, length = 500)
    private String title;

    @Column(name = "problem_statement", columnDefinition = "TEXT")
    private String problemStatement;

    @Column(name = "rationale", columnDefinition = "TEXT")
    private String rationale;

    @Column(name = "proposed_method", columnDefinition = "TEXT")
    private String proposedMethod;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "required_data_resources", columnDefinition = "jsonb")
    private String requiredDataResources;

    @Column(name = "expected_contribution", columnDefinition = "TEXT")
    private String expectedContribution;

    @Column(name = "feasibility_summary", columnDefinition = "TEXT")
    private String feasibilitySummary;

    @Column(name = "remaining_uncertainties", columnDefinition = "TEXT")
    private String remainingUncertainties;

    @Column(name = "counter_evidence_summary", columnDefinition = "TEXT")
    private String counterEvidenceSummary;

    @Column(name = "novelty_score", precision = 5, scale = 2)
    private BigDecimal noveltyScore;

    @Column(name = "feasibility_score", precision = 5, scale = 2)
    private BigDecimal feasibilityScore;

    @Column(name = "impact_score", precision = 5, scale = 2)
    private BigDecimal impactScore;

    @Column(name = "total_score", precision = 5, scale = 2)
    private BigDecimal totalScore;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "score_method", columnDefinition = "jsonb")
    private String scoreMethod;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "selection_status", nullable = false, length = 20)
    private DirectionStatus selectionStatus = DirectionStatus.PROPOSED;

    @Column(name = "selected_at")
    private Instant selectedAt;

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
