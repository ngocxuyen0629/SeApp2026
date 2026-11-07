package com.seapp.dto.paper;

import java.util.List;
import java.util.Map;

public record ResearchMatrixDto(List<String> columns, List<Row> rows) {
    public record Row(PaperDto paper, boolean analyzed, PaperRankDto rank,
            Map<String, AnalysisFieldDto> cells) {
    }
}
