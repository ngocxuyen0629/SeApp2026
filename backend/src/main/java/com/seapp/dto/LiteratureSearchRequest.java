package com.seapp.dto;

import jakarta.validation.constraints.NotBlank;

import java.util.UUID;

public record LiteratureSearchRequest(
        String query,
        UUID problemProfileId,
        Integer perPage,
        Integer page,
        String provider
) {}