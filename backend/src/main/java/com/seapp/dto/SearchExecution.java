package com.seapp.dto;

import java.util.List;

public record SearchExecution(List<PaperMetadata> papers, List<QueryAttempt> attempts, boolean failed) {}
