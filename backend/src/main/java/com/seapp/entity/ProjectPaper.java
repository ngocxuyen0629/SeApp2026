package com.seapp.entity;

import com.seapp.enums.ReadingStatus;
import com.seapp.enums.RelevanceStatus;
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
    name = "project_papers",
    uniqueConstraints = @UniqueConstraint(columnNames = {"project_id", "paper_id"})
)
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class ProjectPaper {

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
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "relevance_status", nullable = false, length = 20)
    private RelevanceStatus relevanceStatus = RelevanceStatus.UNREVIEWED;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "reading_status", nullable = false, length = 20)
    private ReadingStatus readingStatus = ReadingStatus.UNREAD;

    @Column(name = "relevance_score", precision = 6, scale = 5)
    private BigDecimal relevanceScore;

    @Column(name = "user_note", columnDefinition = "TEXT")
    private String userNote;

    @Column(name = "added_at", nullable = false, updatable = false)
    private Instant addedAt;

    @Column(name = "reviewed_at")
    private Instant reviewedAt;
    @PrePersist
    protected void onCreate() {
        if (this.addedAt == null) {
            this.addedAt = Instant.now();
        }
    }

}
