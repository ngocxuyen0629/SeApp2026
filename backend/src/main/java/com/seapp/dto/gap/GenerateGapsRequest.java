package com.seapp.dto.gap;

import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;

/** Optional body of POST /gaps/generate; maxGaps defaults to 5. */
public record GenerateGapsRequest(@Min(1) @Max(10) Integer maxGaps) {
}
