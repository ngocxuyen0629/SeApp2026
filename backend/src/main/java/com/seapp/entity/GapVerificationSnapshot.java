package com.seapp.entity;

import java.time.Instant;
import java.util.UUID;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

/** M6-owned immutable report and bounded execution lease. */
@Entity
@Table(name = "gap_verification_snapshots")
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class GapVerificationSnapshot {
    @Id private UUID id;
    @Column(nullable = false) private UUID gapId;
    @Column(nullable = false) private String status;
    @Column(nullable = false) private Instant startedAt;
    @Column(nullable = false) private Instant expiresAt;
    @JdbcTypeCode(SqlTypes.JSON)
    @Column(columnDefinition = "jsonb") private String reportJson;
}
