package com.seapp.service;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.springframework.stereotype.Component;

import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.dto.paper.PaperDto;
import com.seapp.entity.Evidence;
import com.seapp.entity.Paper;
import com.seapp.entity.PaperAnalysis;
import com.seapp.mapper.EvidenceMapper;

import lombok.RequiredArgsConstructor;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;

/** Entity -> DTO conversion. Must be called inside a transaction (lazy associations). */
@Component
@RequiredArgsConstructor
public class PaperMapper {

    public static final String NOT_REPORTED = "Not Reported";

    private static final TypeReference<List<String>> STRING_LIST = new TypeReference<>() {
    };
    private static final TypeReference<Map<String, Object>> OBJECT_MAP = new TypeReference<>() {
    };

    private final ObjectMapper objectMapper;

    public String toJson(Object value) {
        return objectMapper.writeValueAsString(value);
    }

    public List<String> readStringList(String json) {
        if (json == null || json.isBlank()) {
            return List.of();
        }
        return objectMapper.readValue(json, STRING_LIST);
    }

    /**
     * Reads a text list column written either as a JSON array (the current format) or as plain lines
     * (rows written by gap verification before it switched to JSON).
     */
    public List<String> readStringListLenient(String raw) {
        if (raw == null || raw.isBlank()) {
            return List.of();
        }
        if (raw.stripLeading().startsWith("[")) {
            try {
                return objectMapper.readValue(raw, STRING_LIST);
            } catch (RuntimeException ex) {
                // plain text that merely starts with '[' - fall through to line splitting
            }
        }
        return raw.lines().map(String::strip).filter(s -> !s.isEmpty()).toList();
    }

    public PaperDto toDto(Paper p) {
        return new PaperDto(p.getId(), p.getTitle(), p.getDoi(), p.getAbstractText(), p.getPublicationYear(),
                p.getPublicationVenue(), p.getSourceUrl(), p.getSourceProvider(), p.getExternalId(),
                citationCount(p), evidenceLevel(p), readStringList(p.getAuthors()));
    }

    /** Prefers the normalized column, falls back to the raw provider metadata for rows created before V3. */
    private Integer citationCount(Paper p) {
        if (p.getCitationCount() != null) {
            return p.getCitationCount();
        }
        return readCitationCount(p.getMetadata());
    }

    private Integer readCitationCount(String metadataJson) {
        if (metadataJson == null || metadataJson.isBlank()) {
            return null;
        }
        try {
            Map<String, Object> meta = objectMapper.readValue(metadataJson, OBJECT_MAP);
            Object cited = meta.get("cited_by_count");
            if (cited == null) {
                cited = meta.get("citationCount");
            }
            if (cited instanceof Number n) {
                return n.intValue();
            }
            if (cited != null) {
                return Integer.valueOf(cited.toString());
            }
        } catch (Exception ignored) {
            // Legacy rows may hold malformed metadata; citations are optional.
        }
        return null;
    }

    private String evidenceLevel(Paper p) {
        return (p.getAbstractText() != null && !p.getAbstractText().isBlank()) ? "abstract_only" : "metadata_only";
    }

    public EvidenceDto toDto(Evidence e) {
        Map<String, Object> loc = e.getSourceLocation() == null ? Map.of()
                : objectMapper.readValue(e.getSourceLocation(), OBJECT_MAP);
        Paper paper = e.getPaper();
        boolean verification = loc.containsKey("m6RunId");
        String pdfUrl = EvidenceMapper.archivedPdfUrl(e, loc);
        String sourceUrl = stringValue(loc.get("url"));
        return new EvidenceDto(e.getId(), (String) loc.get("field"), e.getEvidenceText(),
                (String) loc.get("location"), e.getEvidenceType(), e.getOriginType(), e.getVerificationStatus(),
                e.getConfidenceScore(),
                paper == null ? null : paper.getId(),
                paper == null ? stringValue(loc.get("title")) : paper.getTitle(),
                pdfUrl != null ? pdfUrl : sourceUrl != null ? sourceUrl : paper == null ? null : paper.getSourceUrl(),
                paper == null ? stringValue(loc.get("doi")) : paper.getDoi(),
                verification ? e.getEvidenceText() : null,
                verification ? stringValue(loc.get("quote")) : null,
                stringValue(loc.get("sectionUrl")));
    }

    private static String stringValue(Object value) {
        return value instanceof String text && !text.isBlank() ? text : null;
    }

    public PaperAnalysisDto toDto(PaperAnalysis a, List<Evidence> evidence) {
        Map<String, List<EvidenceDto>> byField = new LinkedHashMap<>();
        for (Evidence e : evidence) {
            EvidenceDto dto = toDto(e);
            byField.computeIfAbsent(dto.field(), k -> new ArrayList<>()).add(dto);
        }
        Map<String, AnalysisFieldDto> fields = new LinkedHashMap<>();
        for (String field : PaperAnalysisService.FIELDS) {
            String value = fieldValue(a, field);
            boolean reported = value != null && !NOT_REPORTED.equals(value);
            fields.put(field, new AnalysisFieldDto(reported ? value : NOT_REPORTED, reported,
                    byField.getOrDefault(field, List.of())));
        }
        return new PaperAnalysisDto(a.getId(), a.getVersion(), a.getExtractionStatus(), a.getReviewStatus(),
                a.getAnalysisScope(), a.getConfidenceScore(), a.getCreatedAt(), fields);
    }


    private String fieldValue(PaperAnalysis a, String field) {
        return switch (field) {
            case "research_problem" -> a.getResearchProblem();
            case "research_objective" -> a.getResearchObjective();
            case "target_context" -> a.getTargetContext();
            case "methodology" -> a.getMethodology();
            case "dataset_or_sample" -> a.getDatasetOrSample();
            case "evaluation_metrics" -> {
                List<String> metrics = readStringList(a.getEvaluationMetrics());
                yield metrics.isEmpty() ? null : String.join("; ", metrics);
            }
            case "main_findings" -> a.getMainFindings();
            case "limitations" -> a.getLimitations();
            case "future_work" -> a.getFutureWork();
            default -> null;
        };
    }
}
