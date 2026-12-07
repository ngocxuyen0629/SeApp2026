package com.seapp.dto.paper;

import java.util.List;

public record CitationNeighborhood(String paperId, String publicationPeriod, List<Node> citations, List<Node> references) {
    public record Node(String id, String title, Integer year, Integer citationCount, String publicationPeriod) {}

    public record Seed(String openalexId, String doi, String sourceUrl, String publicationPeriod, boolean loadPeriod) {}
}
