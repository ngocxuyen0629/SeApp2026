package com.seapp.dto.project;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public record CreateProjectRequest(
        @NotBlank(message = "Project title is required.")
        @Size(max = 255, message = "Title must be at most 255 characters.")
        String title,

        @NotBlank(message = "Research idea is required.")
        String originalIdea,

        @Size(max = 255, message = "Research field must be at most 255 characters.")
        String domain,

        Boolean customTitle) {

    public CreateProjectRequest(String title, String originalIdea, String domain) {
        this(title, originalIdea, domain, null);
    }
}
