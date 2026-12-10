package com.seapp.dto.paper;

import java.util.List;
import java.util.UUID;

public record MatrixFindings(String keyFindings, List<Reference> evidenceReferences, String coverageNote) {
    public MatrixFindings(String keyFindings, List<Reference> evidenceReferences) {
        this(keyFindings, evidenceReferences, null);
    }
    public record Reference(String label, UUID evidenceId, String title, String quote, String location, String url,
            String sectionUrl) {}
    public record Source(String label, String title, String scope, String field, String value, String quote, UUID paperId) {
        public Source(String label, String title, String scope, String field, String value, String quote) {
            this(label, title, scope, field, value, quote, null);
        }
    }
    public record Request(List<Source> sources, boolean benchmarkEvidence) {}
    public record Response(String analysis) {}
}
