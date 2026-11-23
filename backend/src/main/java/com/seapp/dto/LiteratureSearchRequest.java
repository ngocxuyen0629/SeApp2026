package com.seapp.dto;

import jakarta.validation.constraints.PositiveOrZero;

import java.util.UUID;
import java.time.LocalDate;
import jakarta.validation.constraints.PastOrPresent;

public record LiteratureSearchRequest(
        String query,
        UUID problemProfileId,
        Integer perPage,
        Integer page,
        String provider,
        @PastOrPresent LocalDate fromPublicationDate,
        Boolean newest,
        Boolean mostCited,
        @PositiveOrZero Integer minCitations
) {
    public LiteratureSearchRequest(String query, UUID problemProfileId, Integer perPage, Integer page, String provider) {
        this(query, problemProfileId, perPage, page, provider, null, null, null, null);
    }
}
