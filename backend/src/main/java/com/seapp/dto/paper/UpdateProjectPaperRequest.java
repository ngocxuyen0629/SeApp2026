package com.seapp.dto.paper;

import com.seapp.enums.ReadingStatus;
import com.seapp.enums.RelevanceStatus;

/** Partial update of the link between a project and one of its papers. Null fields are left untouched. */
public record UpdateProjectPaperRequest(
        RelevanceStatus relevanceStatus,
        ReadingStatus readingStatus,
        String userNote) {
}
