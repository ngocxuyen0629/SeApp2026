package com.seapp.service;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertTrue;

import java.math.BigDecimal;
import java.time.Year;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.dto.paper.PaperDto;
import com.seapp.dto.paper.PaperRankDto;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.RelevanceStatus;

class PaperRankerTest {

    private final PaperRanker ranker = new PaperRanker();

    private PaperDto paper(Integer year, Integer citations) {
        return new PaperDto(UUID.randomUUID(), "t", null, null, year, null, null, null, null, citations,
                "abstract_only", List.of());
    }

    private EvidenceDto evidence(EvidenceVerificationStatus status) {
        return new EvidenceDto(UUID.randomUUID(), "methodology", "x", null, null, null, status, null, null, null,
                null, null, null, null, null);
    }

    /** Analysis where the first {@code reported} of 9 fields are reported, each backed by one evidence. */
    private PaperAnalysisDto analysis(int reported, double confidence, EvidenceVerificationStatus ev) {
        Map<String, AnalysisFieldDto> fields = new LinkedHashMap<>();
        List<String> names = PaperAnalysisService.FIELDS;
        for (int i = 0; i < names.size(); i++) {
            boolean r = i < reported;
            fields.put(names.get(i), new AnalysisFieldDto(r ? "v" : "Not Reported", r,
                    r ? List.of(evidence(ev)) : List.of()));
        }
        return new PaperAnalysisDto(UUID.randomUUID(), 1, null, null, null, BigDecimal.valueOf(confidence), null,
                fields);
    }

    @Test
    @DisplayName("Bài đầy đủ, có bằng chứng xếp trên bài thiếu thông tin")
    void completeAnalysisRanksFirst() {
        PaperDto full = paper(Year.now().getValue(), 500);
        PaperDto thin = paper(Year.now().getValue(), 500);
        Map<UUID, PaperRankDto> r = ranker.rank(List.of(
                new PaperRanker.Candidate(thin, RelevanceStatus.UNREVIEWED,
                        analysis(2, 0.9, EvidenceVerificationStatus.VERIFIED)),
                new PaperRanker.Candidate(full, RelevanceStatus.UNREVIEWED,
                        analysis(9, 0.9, EvidenceVerificationStatus.VERIFIED))));
        assertEquals(1, r.get(full.id()).rank());
        assertEquals(2, r.get(thin.id()).rank());
        assertTrue(r.get(full.id()).score() > r.get(thin.id()).score());
    }

    @Test
    @DisplayName("Score bằng tổng breakdown và tối đa 100")
    void scoreIsSumOfBreakdown() {
        PaperDto p = paper(Year.now().getValue(), 100000);
        PaperRankDto dto = ranker.rank(List.of(new PaperRanker.Candidate(p, RelevanceStatus.SELECTED,
                analysis(9, 1.0, EvidenceVerificationStatus.VERIFIED)))).get(p.id());
        assertEquals(100.0, dto.score(), 0.11);
        assertEquals(dto.score(), dto.breakdown().values().stream().mapToDouble(Double::doubleValue).sum(), 0.11);
    }

    @Test
    @DisplayName("Chưa phân tích xếp sau đã phân tích dù trích dẫn cao; bài REJECTED xếp cuối")
    void unanalyzedAndRejectedGoLast() {
        PaperDto analyzed = paper(2000, 0);
        PaperDto unanalyzed = paper(Year.now().getValue(), 5000);
        PaperDto rejected = paper(Year.now().getValue(), 5000);
        Map<UUID, PaperRankDto> r = ranker.rank(List.of(
                new PaperRanker.Candidate(rejected, RelevanceStatus.REJECTED,
                        analysis(9, 1.0, EvidenceVerificationStatus.VERIFIED)),
                new PaperRanker.Candidate(unanalyzed, RelevanceStatus.UNREVIEWED, null),
                new PaperRanker.Candidate(analyzed, RelevanceStatus.UNREVIEWED,
                        analysis(1, 0.1, EvidenceVerificationStatus.UNVERIFIED))));
        assertEquals(1, r.get(analyzed.id()).rank());
        assertEquals(2, r.get(unanalyzed.id()).rank());
        assertEquals(3, r.get(rejected.id()).rank());
    }

    @Test
    @DisplayName("Evidence bị REJECTED không được tính là bằng chứng")
    void rejectedEvidenceDoesNotCount() {
        PaperDto p = paper(null, null);
        PaperRankDto dto = ranker.rank(List.of(new PaperRanker.Candidate(p, RelevanceStatus.UNREVIEWED,
                analysis(9, 0.5, EvidenceVerificationStatus.REJECTED)))).get(p.id());
        assertEquals(0.0, dto.breakdown().get("evidence"));
        assertEquals(0.0, dto.breakdown().get("citations"));
        assertEquals(0.0, dto.breakdown().get("recency"));
    }
}
