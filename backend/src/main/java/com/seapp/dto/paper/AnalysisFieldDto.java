package com.seapp.dto.paper;

import java.util.List;

/** One extracted attribute: its value ("Not Reported" when absent) and the evidence behind it. */
public record AnalysisFieldDto(String value, boolean reported, List<EvidenceDto> evidence) {
}
