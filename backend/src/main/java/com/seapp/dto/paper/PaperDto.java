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
        String externalId,
        /** Normalized citation count; null when the provider did not report one. */
        Integer citationCount,
        /** "abstract_only" when only the abstract is available, otherwise "metadata_only". */
        String evidenceLevel,
        List<String> authors) {
}
