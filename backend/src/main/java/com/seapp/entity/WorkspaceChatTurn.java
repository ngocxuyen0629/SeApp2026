package com.seapp.entity;

import java.time.Instant;
import java.util.UUID;
import jakarta.persistence.*;
import lombok.*;
import org.hibernate.annotations.UuidGenerator;

@Entity
@Table(name = "workspace_chat_turns", uniqueConstraints = @UniqueConstraint(columnNames = {"project_id", "request_id"}))
@Getter @Setter @Builder @NoArgsConstructor @AllArgsConstructor
public class WorkspaceChatTurn {
    @Id @UuidGenerator
    private UUID id;
    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "project_id", nullable = false)
    private ResearchProject project;
    @Column(name = "request_id", nullable = false)
    private UUID requestId;
    @Column(name = "user_text", nullable = false, columnDefinition = "TEXT")
    private String userText;
    @Column(nullable = false, length = 20)
    private String section;
    @Column(name = "response_text", nullable = false, columnDefinition = "TEXT")
    private String responseText;
    @Column(name = "created_at", nullable = false)
    private Instant createdAt;
}
