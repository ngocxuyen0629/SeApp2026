package com.seapp.service;

import java.math.BigDecimal;
import java.time.Year;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.springframework.stereotype.Component;

import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.dto.paper.PaperDto;
import com.seapp.dto.paper.PaperRankDto;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.RelevanceStatus;

/**
 * Ranks the papers of a project by how well their analysis can be trusted and used. The score is a
 * comparison aid, not a verdict: it only looks at data we hold (analysis completeness, evidence
 * backing, extraction confidence, citations, recency).
 *
 * <p>Order: rejected papers last, then analyzed before not-yet-analyzed, then score descending.
 */
@Component
public class PaperRanker {

    static final double W_COMPLETENESS = 40;
    static final double W_EVIDENCE = 25;
    static final double W_CONFIDENCE = 15;
    static final double W_CITATIONS = 12;
    static final double W_RECENCY = 8;

    private static final int RECENCY_WINDOW_YEARS = 10;
    /** Citations at which the citation component saturates (log scale). */
    private static final double CITATION_CAP = 1000;

    public record Candidate(PaperDto paper, RelevanceStatus relevance, PaperAnalysisDto analysis) {
    }

    /** Returns the ranking keyed by paper id; ranks are 1-based and unique. */
    public Map<UUID, PaperRankDto> rank(List<Candidate> candidates) {
        record Scored(Candidate c, Map<String, Double> breakdown, double total) {
        }
        List<Scored> scored = new ArrayList<>();
        for (Candidate c : candidates) {
            Map<String, Double> b = breakdown(c);
            scored.add(new Scored(c, b, b.values().stream().mapToDouble(Double::doubleValue).sum()));
        }
        scored.sort(Comparator
                .comparing((Scored s) -> s.c().relevance() == RelevanceStatus.REJECTED)
                .thenComparing(s -> s.c().analysis() == null)
                .thenComparing(Comparator.comparingDouble(Scored::total).reversed()));

        Map<UUID, PaperRankDto> out = new LinkedHashMap<>();
        int rank = 1;
        for (Scored s : scored) {
            out.put(s.c().paper().id(), new PaperRankDto(rank++, round(s.total()), s.breakdown()));
        }
        return out;
    }

    private Map<String, Double> breakdown(Candidate c) {
        Map<String, Double> b = new LinkedHashMap<>();
        PaperAnalysisDto a = c.analysis();
        double completeness = 0;
        double evidence = 0;
        double confidence = 0;
        if (a != null && !a.fields().isEmpty()) {
            long reported = a.fields().values().stream().filter(AnalysisFieldDto::reported).count();
            completeness = (double) reported / a.fields().size();
            long backed = a.fields().values().stream()
                    .filter(AnalysisFieldDto::reported)
                    .filter(f -> f.evidence().stream().anyMatch(PaperRanker::usable))
                    .count();
            evidence = reported == 0 ? 0 : (double) backed / reported;
            confidence = clamp(a.confidence());
        }
        b.put("completeness", round(completeness * W_COMPLETENESS));
        b.put("evidence", round(evidence * W_EVIDENCE));
        b.put("confidence", round(confidence * W_CONFIDENCE));
        b.put("citations", round(citations(c.paper().citationCount()) * W_CITATIONS));
        b.put("recency", round(recency(c.paper().publicationYear()) * W_RECENCY));
        return b;
    }

    private static boolean usable(EvidenceDto e) {
        return e.verificationStatus() != EvidenceVerificationStatus.REJECTED;
    }

    private static double citations(Integer count) {
        if (count == null || count <= 0) {
            return 0;
        }
        return Math.min(1, Math.log10(1 + count) / Math.log10(1 + CITATION_CAP));
    }

    private static double recency(Integer year) {
        if (year == null) {
            return 0;
        }
        int age = Math.max(0, Year.now().getValue() - year);
        return Math.max(0, 1 - (double) age / RECENCY_WINDOW_YEARS);
    }

    private static double clamp(BigDecimal v) {
        return v == null ? 0 : Math.max(0, Math.min(1, v.doubleValue()));
    }

    private static double round(double v) {
        return Math.round(v * 10) / 10.0;
    }
}
