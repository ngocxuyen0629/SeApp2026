package com.seapp.dto.paper;

import com.seapp.enums.ReadingStatus;
import com.seapp.enums.RelevanceStatus;

public record PaperDetailDto(
        PaperDto paper,
        RelevanceStatus relevanceStatus,
        ReadingStatus readingStatus,
        String userNote,
        /** Latest analysis, or null if the paper has not been analyzed yet. */
        PaperAnalysisDto analysis,
        /** Set by the link endpoint to distinguish an insertion from an idempotent replay. */
        Boolean newlyLinked) {
    public PaperDetailDto(PaperDto paper, RelevanceStatus relevanceStatus, ReadingStatus readingStatus,
                          String userNote, PaperAnalysisDto analysis) {
        this(paper, relevanceStatus, readingStatus, userNote, analysis, null);
    }
}
