package com.seapp.entity;

import com.seapp.dto.BenchmarkBaseline;
import com.seapp.dto.BenchmarkSota;
import com.seapp.dto.LeaderboardEntry;
import com.seapp.dto.QueryAttempt;
import com.seapp.enums.SearchPurpose;
import com.seapp.enums.SearchStatus;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.annotations.UuidGenerator;
import org.hibernate.type.SqlTypes;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

@Entity
@Table(name = "literature_searches")
@Getter @Setter @NoArgsConstructor @AllArgsConstructor @Builder
public class LiteratureSearch {

    @Id
    @UuidGenerator
    @Column(name = "id", updatable = false, nullable = false)
    private UUID id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "project_id", nullable = false)
    private ResearchProject project;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "problem_profile_id")
    private ProblemProfile problemProfile;

    @Column(name = "provider", length = 100)
    private String provider;

    @Column(name = "query_text", nullable = false, columnDefinition = "TEXT")
    private String queryText;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "query_attempts")
    private List<QueryAttempt> queryAttempts;

    @Column(name = "benchmark_name", length = 100)
    private String benchmarkName;

    @Column(name = "after_clarification", nullable = false)
    private boolean afterClarification;

    @Column(name = "benchmark_search", nullable = false)
    private boolean benchmarkSearch;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "leaderboard_entries")
    private List<LeaderboardEntry> leaderboardEntries;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "benchmark_sota")
    private List<BenchmarkSota> benchmarkSota;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "benchmark_baselines")
    private List<BenchmarkBaseline> benchmarkBaselines;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "search_purpose", nullable = false, length = 30)
    private SearchPurpose searchPurpose = SearchPurpose.INITIAL_DISCOVERY;

    @Builder.Default
    @JdbcTypeCode(SqlTypes.NAMED_ENUM)
    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    private SearchStatus status = SearchStatus.PENDING;

    @Builder.Default
    @Column(name = "result_count", nullable = false)
    private int resultCount = 0;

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
