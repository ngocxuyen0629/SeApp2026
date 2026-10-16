package com.seapp.entity;

import jakarta.persistence.*;
import lombok.*;

import java.io.Serializable;
import java.util.UUID;

@Entity
@Table(name = "project_paper_tags")
@Getter
@Setter
@NoArgsConstructor
@AllArgsConstructor
@Builder
public class ProjectPaperTag {

    @EmbeddedId
    private ProjectPaperTagId id;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @MapsId("projectPaperId")
    @JoinColumn(name = "project_paper_id", nullable = false)
    private ProjectPaper projectPaper;

    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @MapsId("tagId")
    @JoinColumn(name = "tag_id", nullable = false)
    private ResearchTag tag;

    @Embeddable
    @Getter
    @Setter
    @NoArgsConstructor
    @AllArgsConstructor
    @EqualsAndHashCode
    public static class ProjectPaperTagId implements Serializable {
        private static final long serialVersionUID = 1L;

        @Column(name = "project_paper_id")
        private UUID projectPaperId;

        @Column(name = "tag_id")
        private UUID tagId;
    }
}
