package com.seapp.entity;

import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import java.io.Serializable;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "literature_search_results")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class LiteratureSearchResult {

    @EmbeddedId
    private LiteratureSearchResultId id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @MapsId("searchId")
    @JoinColumn(name = "search_id", nullable = false)
    private LiteratureSearch search;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @MapsId("paperId")
    @JoinColumn(name = "paper_id", nullable = false)
    private Paper paper;

    @Column(name = "relevance_score", precision = 6, scale = 5)
    private BigDecimal relevanceScore;

    @Column(name = "rank_position")
    private Integer rankPosition;

    @Column(name = "screened_position")
    private Integer screenedPosition;

    @Column(name = "verified_position")
    private Integer verifiedPosition;

    @Column(name = "citation_count")
    private Integer citationCount;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(name = "raw_result", columnDefinition = "jsonb")
    private String rawResult;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @PrePersist
    protected void onCreate() {
        if (this.createdAt == null) {
            this.createdAt = Instant.now();
        }
    }

    @Embeddable
    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @EqualsAndHashCode
    public static class LiteratureSearchResultId implements Serializable {
        private static final long serialVersionUID = 1L;

        @Column(name = "search_id")
        private UUID searchId;

        @Column(name = "paper_id")
        private UUID paperId;
    }
}
