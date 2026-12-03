package com.seapp.dto.project;

import com.seapp.enums.JourneyStage;
import com.seapp.enums.ProjectStatus;
import jakarta.validation.constraints.Size;

public record UpdateProjectRequest(
        @Size(max = 255, message = "Title must be at most 255 characters.")
        String title,

        String originalIdea,

        @Size(max = 255, message = "Research field must be at most 255 characters.")
        String domain,

        JourneyStage currentStage,

        ProjectStatus status) {
}
