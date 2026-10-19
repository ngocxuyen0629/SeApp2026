package com.seapp.dto.paper;

import java.util.List;

import jakarta.validation.constraints.NotBlank;

public record AddPaperRequest(
        @NotBlank String title,
        String doi,
        String abstractText,
        Integer publicationYear,
        String publicationVenue,
        String sourceUrl,
        String sourceProvider,
        String externalId,
        List<String> authors) {
}
