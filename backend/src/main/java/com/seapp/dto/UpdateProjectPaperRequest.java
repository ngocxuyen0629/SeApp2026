package com.seapp.dto;

import com.seapp.enums.ReadingStatus;
import com.seapp.enums.RelevanceStatus;

public record UpdateProjectPaperRequest(
        RelevanceStatus relevanceStatus,
        ReadingStatus readingStatus,
        String userNote
) {}