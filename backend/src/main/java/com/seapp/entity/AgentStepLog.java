package com.seapp.entity;

import com.seapp.enums.AgentStepStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.UuidGenerator;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.UUID;

@Entity
@Table(
    name = "agent_step_logs",
    uniqueConstraints = @UniqueConstraint(columnNames = {"agent_run_id", "step_order"})
)
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class AgentStepLog {

    @Id
    @UuidGenerator
    @Column(name = "id", updatable = false, nullable = false)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "agent_run_id", nullable = false)
    private AgentRun agentRun;

    @Column(name = "step_name", nullable = false, length = 100)
    private String stepName;

    @Column(name = "step_order", nullable = false)
    private int stepOrder;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "input_reference", columnDefinition = "jsonb")
    private String inputReference;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "output_reference", columnDefinition = "jsonb")
    private String outputReference;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    private AgentStepStatus status = AgentStepStatus.PENDING;

    @Column(name = "execution_time_ms")
    private Long executionTimeMs;

    @Column(name = "error_message", columnDefinition = "TEXT")
    private String errorMessage;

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
