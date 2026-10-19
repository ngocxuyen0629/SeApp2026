package com.seapp.service;

import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import com.seapp.dto.PaperMetadata;
import com.seapp.dto.PaperResponse;
import com.seapp.entity.Paper;
import com.seapp.repository.PaperRepository;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.util.List;
import java.util.UUID;

@Service
public class PaperService {

    private final PaperRepository paperRepository;
    private final ObjectMapper objectMapper;

    public PaperService(PaperRepository paperRepository) {
        this.paperRepository = paperRepository;
        this.objectMapper = new ObjectMapper();
    }

    @Transactional
    public Paper upsert(PaperMetadata meta) {
        Paper existing = null;
        if (meta.doi() != null && !meta.doi().isBlank()) {
            existing = paperRepository.findByDoi(meta.doi()).orElse(null);
        }
        if (existing == null && meta.sourceProvider() != null && meta.externalId() != null) {
            existing = paperRepository.findBySourceProviderAndExternalId(meta.sourceProvider(), meta.externalId()).orElse(null);
        }
        if (existing != null) {
            return existing;
        }
        Paper p = new Paper();
        p.setTitle(meta.title() == null ? "" : meta.title());
        p.setDoi(meta.doi());
        p.setAbstractText(meta.abstractText());
        p.setPublicationYear(meta.publicationYear());
        p.setPublicationVenue(meta.venue());
        p.setCitationCount(meta.citationCount());
        p.setSourceUrl(meta.sourceUrl());
        p.setSourceProvider(meta.sourceProvider());
        p.setExternalId(meta.externalId());
        p.setAuthors(toJson(meta.authors()));
        p.setMetadata(meta.metadataJson());
        return paperRepository.save(p);
    }

    @Transactional(readOnly = true)
    public Paper getById(UUID id) {
        return paperRepository.findById(id)
                .orElseThrow(() -> new IllegalArgumentException("Paper not found: " + id));
    }

    public PaperResponse toResponse(Paper p) {
        List<String> authors = parseAuthors(p.getAuthors());
        String level = (p.getAbstractText() != null && !p.getAbstractText().isBlank()) ? "abstract_only" : "metadata_only";
        // Prefer the normalized column; fall back to the raw metadata for legacy rows.
        Integer citations = p.getCitationCount() != null
                ? p.getCitationCount()
                : extractCitations(p.getMetadata());
        return new PaperResponse(
                p.getId(),
                p.getTitle(),
                authors,
                p.getPublicationYear(),
                p.getPublicationVenue(),
                p.getDoi(),
                p.getSourceUrl(),
                citations,
                p.getAbstractText(),
                p.getSourceProvider(),
                p.getExternalId(),
                level
        );
    }

    private String toJson(List<String> authors) {
        if (authors == null) return null;
        try {
            return objectMapper.writeValueAsString(authors);
        } catch (Exception e) {
            return null;
        }
    }

    private Integer extractCitations(String metadataJson) {
        if (metadataJson == null || metadataJson.isBlank()) return null;
        try {
            tools.jackson.databind.JsonNode node = objectMapper.readTree(metadataJson);
            if (node.hasNonNull("cited_by_count")) return node.get("cited_by_count").asInt();
            if (node.hasNonNull("citationCount")) return node.get("citationCount").asInt();
        } catch (Exception ignored) {
        }
        return null;
    }

    private List<String> parseAuthors(String json) {
        if (json == null || json.isBlank()) return List.of();
        try {
            return objectMapper.readValue(json, new TypeReference<List<String>>() {});
        } catch (Exception e) {
            return List.of();
        }
    }
}
