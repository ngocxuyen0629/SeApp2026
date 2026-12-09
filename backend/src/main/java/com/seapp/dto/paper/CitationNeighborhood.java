package com.seapp.dto.paper;

import java.util.List;

public record CitationNeighborhood(String paperId, String publicationPeriod, List<Node> citations, List<Node> references,
                                   Similarity similarity) {
    public record Node(String id, String title, Integer year, Integer citationCount, String publicationPeriod,
                       String publicationDate) {}

    public record Similarity(List<Node> papers, List<SimilarityEdge> edges, List<CitationEdge> citationEdges) {}

    public record CitationEdge(String source, String target) {}

    public record SimilarityEdge(String source, String target, double score, int sharedReferences, int sharedCitations) {}

    public record Seed(String openalexId, String doi, String sourceUrl, String publicationPeriod, boolean loadPeriod,
                       boolean similarity) {}
}
