package com.seapp.dto.project;

import com.seapp.enums.JourneyStage;
import com.seapp.enums.ProjectStatus;
import jakarta.validation.constraints.Size;

public record UpdateProjectRequest(
        @Size(max = 255, message = "Tiêu đề không được vượt quá 255 ký tự")
        String title,

        String originalIdea,

        @Size(max = 255, message = "Lĩnh vực nghiên cứu không được vượt quá 255 ký tự")
        String domain,

        JourneyStage currentStage,

        ProjectStatus status) {
}
