package com.seapp.entity;

import com.seapp.enums.ClarificationStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.UuidGenerator;
import org.hibernate.type.SqlTypes;
import java.util.Map;

import java.time.Instant;

import java.util.UUID;

@Entity
@Table(name = "problem_profiles", uniqueConstraints = @UniqueConstraint(columnNames = { "project_id", "version" }))
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class ProblemProfile {

    @Id
    @UuidGenerator
    @Column(name = "id", updatable = false, nullable = false)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "project_id", nullable = false)
    private ResearchProject project;

    @Column(name = "version", nullable = false)
    private int version;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "profile_data", nullable = false, columnDefinition = "jsonb")
    private Map<String, Object> profileData;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "clarification_status", nullable = false, length = 20)
    private ClarificationStatus clarificationStatus = ClarificationStatus.DRAFT;

    @Builder.Default
    @Column(name = "created_by", nullable = false, length = 20)
    private String createdBy = "USER";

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
