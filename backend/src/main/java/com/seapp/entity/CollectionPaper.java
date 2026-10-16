package com.seapp.entity;

import jakarta.persistence.*;
import lombok.*;

import java.io.Serializable;
import java.time.Instant;
import java.util.UUID;

@Entity
@Table(name = "collection_papers")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class CollectionPaper {

    @EmbeddedId
    private CollectionPaperId id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @MapsId("collectionId")
    @JoinColumn(name = "collection_id", nullable = false)
    private PaperCollection collection;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @MapsId("projectPaperId")
    @JoinColumn(name = "project_paper_id", nullable = false)
    private ProjectPaper projectPaper;

    @Column(name = "added_at", nullable = false)
    private Instant addedAt;

    @PrePersist
    protected void onCreate() {
        if (this.addedAt == null) {
            this.addedAt = Instant.now();
        }
    }

    @Embeddable
    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @EqualsAndHashCode
    public static class CollectionPaperId implements Serializable {
        private static final long serialVersionUID = 1L;

        @Column(name = "collection_id")
        private UUID collectionId;

        @Column(name = "project_paper_id")
        private UUID projectPaperId;
    }
}
