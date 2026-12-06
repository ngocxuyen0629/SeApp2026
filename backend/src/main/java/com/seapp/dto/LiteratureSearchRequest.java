package com.seapp.dto;

import jakarta.validation.constraints.PositiveOrZero;
import jakarta.validation.constraints.Size;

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
        @PositiveOrZero Integer minCitations,
        @Size(max = 100) String benchmarkName
) {
    public LiteratureSearchRequest(String query, UUID problemProfileId, Integer perPage, Integer page, String provider,
                                   LocalDate fromPublicationDate, Boolean newest, Boolean mostCited, Integer minCitations) {
        this(query, problemProfileId, perPage, page, provider, fromPublicationDate, newest, mostCited, minCitations, null);
    }

    public LiteratureSearchRequest(String query, UUID problemProfileId, Integer perPage, Integer page, String provider) {
        this(query, problemProfileId, perPage, page, provider, null, null, null, null);
    }
}
