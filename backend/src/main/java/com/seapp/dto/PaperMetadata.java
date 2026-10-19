package com.seapp.dto;

import java.util.List;

public record PaperMetadata(
        String sourceProvider,
        String externalId,
        String title,
        List<String> authors,
        Integer publicationYear,
        String venue,
        String doi,
        String sourceUrl,
        String abstractText,
        Integer citationCount,
        String metadataJson
) {}