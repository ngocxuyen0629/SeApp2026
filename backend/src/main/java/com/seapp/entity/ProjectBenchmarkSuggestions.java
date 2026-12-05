package com.seapp.entity;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

import com.seapp.dto.paper.BenchmarkSuggestionDto.Verified;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;

@Entity
@Table(name = "project_benchmark_suggestions")
@Getter
@Setter
@NoArgsConstructor
public class ProjectBenchmarkSuggestions {
    @Id
    private UUID projectId;
    private UUID profileId;
    private Instant profileUpdatedAt;
    private UUID discoveryId;

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(nullable = false, columnDefinition = "jsonb")
    private List<Verified> suggestions = List.of();

    @JdbcTypeCode(SqlTypes.JSON)
    @Column(nullable = false, columnDefinition = "jsonb")
    private List<Verified> addedBenchmarks = List.of();

    public ProjectBenchmarkSuggestions(UUID projectId) {
        this.projectId = projectId;
    }
}
