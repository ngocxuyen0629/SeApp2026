package com.seapp.dto.gap;

import com.seapp.enums.GapVerificationStatus;

import jakarta.validation.constraints.NotNull;

/** The user's verdict on a gap; this is what lets the GAP_VERIFICATION stage complete. */
public record ReviewGapRequest(@NotNull GapVerificationStatus verificationStatus) {
}
