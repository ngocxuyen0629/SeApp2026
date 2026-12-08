package com.seapp.dto.verification;

import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.seapp.ai.AiGapVerification;
import com.seapp.entity.Evidence;

/** One paper examined during verification, plus the persisted evidence row it maps to. */
@JsonIgnoreProperties(ignoreUnknown = true)
public record ReportPaperDto(
        String provider,
        String externalId,
        String title,
        Integer year,
        String venue,
        String doi,
        String url,
        String stance,
        String claim,
        String quote,
        Double confidence,
        UUID evidenceId,
        Integer pdfPage,
        String location,
        String sectionUrl) {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<java.util.Map<String, Object>> MAP = new TypeReference<>() { };

    public static ReportPaperDto of(AiGapVerification.FoundPaper p, UUID evidenceId) {
        return new ReportPaperDto(p.provider(), p.externalId(), p.title(), p.year(), p.venue(),
                p.doi(), p.url(), p.stance(), p.claim(), p.quote(), p.confidence(), evidenceId, p.pdfPage(),
                p.location(), p.sectionUrl());
    }

    public static ReportPaperDto fromEntity(Evidence e) {
        String provider = null, externalId = null, title = null, venue = null, doi = null, url = null,
                stance = null, claim = e.getEvidenceText(), quote = null;
        Integer year = null, pdfPage = null;
        String location = null, sectionUrl = null;
        Double confidence = e.getConfidenceScore() == null ? null : e.getConfidenceScore().doubleValue();
        try {
            var loc = JSON.readValue(e.getSourceLocation(), MAP);
            provider = str(loc.get("provider"));
            externalId = str(loc.get("externalId"));
            title = str(loc.get("title"));
            venue = str(loc.get("venue"));
            doi = str(loc.get("doi"));
            url = str(loc.get("url"));
            stance = str(loc.get("stance"));
            quote = str(loc.get("quote"));
            location = str(loc.get("location"));
            sectionUrl = str(loc.get("sectionUrl"));
            if (loc.get("year") instanceof Number n) year = n.intValue();
            if (loc.get("pdfPage") instanceof Number n) pdfPage = n.intValue();
        } catch (Exception ignored) {
            // provenance jsonb is written by GapVerificationService; nothing else parses it
        }
        return new ReportPaperDto(provider, externalId, title, year, venue, doi, url,
                stance, claim, quote, confidence, e.getId(), pdfPage, location, sectionUrl);
    }

    private static String str(Object v) {
        return v == null ? null : String.valueOf(v);
    }
}
