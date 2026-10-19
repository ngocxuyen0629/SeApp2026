package com.seapp.dto.paper;

import java.util.List;
import java.util.UUID;

public record PaperDto(
        UUID id,
        String title,
        String doi,
        String abstractText,
        Integer publicationYear,
        String publicationVenue,
        String sourceUrl,
        String sourceProvider,
        List<String> authors) {
}
