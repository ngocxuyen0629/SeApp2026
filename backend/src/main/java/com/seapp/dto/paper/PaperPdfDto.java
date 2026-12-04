package com.seapp.dto.paper;

import java.util.UUID;

public record PaperPdfDto(UUID uploadId, UUID paperId, String title) {}
