package com.seapp.dto.clarification;

import java.util.UUID;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** A user message. {@code clientTurnId} makes a resend idempotent; both optional ids are filled in by the backend. */
public record TurnRequest(
        @NotBlank @Size(max = 8000) String text,
        UUID clientTurnId,
        Integer expectedRevision) {
}
