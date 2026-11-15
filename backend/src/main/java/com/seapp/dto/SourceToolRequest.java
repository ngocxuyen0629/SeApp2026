package com.seapp.dto;

import java.util.List;
import java.util.UUID;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/** Project IDs only: source/provider IDs are resolved on the server. */
public record SourceToolRequest(
        @NotNull @Pattern(regexp = "get_paper_details|explore_citations|recommend_papers") String action,
        UUID paper_id,
        @Size(max = 255) @Pattern(regexp = "10\\.\\d{4,9}/[^\\s?#]+") String doi,
        @Pattern(regexp = "citations|references") String relation,
        @Size(max = 10) List<@NotNull UUID> paper_ids,
        @Size(max = 10) List<@NotNull UUID> exclude_paper_ids,
        @Min(1) @Max(50) Integer limit
) { }
