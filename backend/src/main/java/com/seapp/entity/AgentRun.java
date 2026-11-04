package com.seapp.entity;

import com.seapp.enums.AgentRunStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.UuidGenerator;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "agent_runs")
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class AgentRun {

    @Id
    @UuidGenerator
    @Column(name = "id", updatable = false, nullable = false)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "project_id", nullable = false)
    private ResearchProject project;

    @Column(name = "workflow_type", nullable = false, length = 100)
    private String workflowType;

    @Column(name = "current_step", length = 100)
    private String currentStep;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 25)
    private AgentRunStatus status = AgentRunStatus.PENDING;

    @Builder.Default
    @Column(name = "iteration_count", nullable = false)
    private int iterationCount = 0;

    @Builder.Default
    @Column(name = "max_iterations", nullable = false)
    private int maxIterations = 5;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "input_reference", columnDefinition = "jsonb")
    private String inputReference;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "output_reference", columnDefinition = "jsonb")
    private String outputReference;

    @Column(name = "stop_reason", columnDefinition = "TEXT")
    private String stopReason;

    @Column(name = "error_summary", columnDefinition = "TEXT")
    private String errorSummary;

    @Column(name = "started_at")
    private Instant startedAt;

    @Column(name = "completed_at")
    private Instant completedAt;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @PrePersist
    protected void onCreate() {
        if (this.createdAt == null) {
            this.createdAt = Instant.now();
        }
    }
}
