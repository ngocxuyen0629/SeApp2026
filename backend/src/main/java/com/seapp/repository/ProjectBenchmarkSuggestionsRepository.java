package com.seapp.repository;

import java.util.UUID;

import org.springframework.data.jpa.repository.JpaRepository;

import com.seapp.entity.ProjectBenchmarkSuggestions;

public interface ProjectBenchmarkSuggestionsRepository extends JpaRepository<ProjectBenchmarkSuggestions, UUID> {}
