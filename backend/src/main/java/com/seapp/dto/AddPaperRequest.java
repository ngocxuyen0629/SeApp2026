package com.seapp.dto;

import jakarta.validation.constraints.NotNull;

import java.util.UUID;

public record AddPaperRequest(
        @NotNull UUID paperId
) {}