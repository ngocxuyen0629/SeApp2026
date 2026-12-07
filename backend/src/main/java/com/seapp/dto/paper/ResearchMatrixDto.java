package com.seapp.dto.paper;

import java.util.List;
import java.util.Map;
import com.seapp.enums.AnalysisScope;

public record ResearchMatrixDto(List<String> columns, List<Row> rows, MatrixFindings comparison) {
    public ResearchMatrixDto(List<String> columns, List<Row> rows) {
        this(columns, rows, null);
    }
    public record Row(PaperDto paper, boolean analyzed, PaperRankDto rank,
            Map<String, AnalysisFieldDto> cells, AnalysisScope analysisScope) {
    }
}
