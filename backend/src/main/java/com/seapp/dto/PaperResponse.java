package com.seapp.dto;

import java.util.List;
import java.util.UUID;

public record PaperResponse(
        UUID id,
        String title,
        List<String> authors,
        Integer year,
        String venue,
        String doi,
        String url,
        Integer citations,
        String abstractText,
        String sourceProvider,
        String externalId,
        String level
) {}