package com.seapp.dto.paper;

import java.util.List;
import java.util.UUID;

import com.seapp.dto.BenchmarkSota;
import jakarta.validation.constraints.Size;

public record PaperPdfDto(UUID uploadId, UUID paperId, UUID matchedPaperId, String title, String readStatus,
        BenchmarkSota evidence, List<String> reviewReasons) {
    public record ConfirmRequest(@Size(max = 1000) String title) {}

    public record BenchmarkSuggestion(String benchmark, int page) {}
}
