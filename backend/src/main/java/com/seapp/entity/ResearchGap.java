package com.seapp.entity;

import com.seapp.enums.GapOrigin;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import jakarta.persistence.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;
import lombok.*;
import org.hibernate.annotations.UuidGenerator;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "research_gaps")
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class ResearchGap {

    @Id
    @UuidGenerator
    @Column(name = "id", updatable = false, nullable = false)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "project_id", nullable = false)
    private ResearchProject project;

    @Column(name = "title", nullable = false, length = 500)
    private String title;

    @Column(name = "description", nullable = false, columnDefinition = "TEXT")
    private String description;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "gap_type", nullable = false, length = 25)
    private GapType gapType = GapType.OTHER;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "claim_origin", nullable = false, length = 25)
    private GapOrigin claimOrigin = GapOrigin.POTENTIAL_GAP;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "verification_status", nullable = false, length = 25)
    private GapVerificationStatus verificationStatus = GapVerificationStatus.PROPOSED;

    @Column(name = "reasoning_summary", columnDefinition = "TEXT")
    private String reasoningSummary;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "novelty_assessment", columnDefinition = "jsonb")
    private String noveltyAssessment;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "feasibility_assessment", columnDefinition = "jsonb")
    private String feasibilityAssessment;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "impact_assessment", columnDefinition = "jsonb")
    private String impactAssessment;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "verification_brief", columnDefinition = "jsonb")
    private String verificationBrief;

    @Column(name = "known_limitations", columnDefinition = "TEXT")
    private String knownLimitations;

    @Column(name = "reviewed_at")
    private Instant reviewedAt;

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
