package com.seapp.dto.project;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

public record CreateProjectRequest(
        @NotBlank(message = "Tiêu đề dự án không được để trống")
        @Size(max = 255, message = "Tiêu đề không được vượt quá 255 ký tự")
        String title,

        @NotBlank(message = "Ý tưởng nghiên cứu ban đầu không được để trống")
        String originalIdea,

        @Size(max = 255, message = "Lĩnh vực nghiên cứu không được vượt quá 255 ký tự")
        String domain,

        Boolean customTitle) {

    public CreateProjectRequest(String title, String originalIdea, String domain) {
        this(title, originalIdea, domain, null);
    }
}
