package com.seapp.dto.clarification;

import java.util.UUID;

import jakarta.validation.constraints.NotNull;

public record RetryRequest(@NotNull UUID clientTurnId, Integer expectedRevision) {
}
