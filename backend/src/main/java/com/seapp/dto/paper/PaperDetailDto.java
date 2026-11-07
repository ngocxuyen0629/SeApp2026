package com.seapp.dto.paper;

import com.seapp.enums.ReadingStatus;
import com.seapp.enums.RelevanceStatus;

public record PaperDetailDto(
        PaperDto paper,
        RelevanceStatus relevanceStatus,
        ReadingStatus readingStatus,
        String userNote,
        /** Latest analysis, or null if the paper has not been analyzed yet. */
        PaperAnalysisDto analysis) {
}
