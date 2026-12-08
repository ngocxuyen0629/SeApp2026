package com.seapp.mapper;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Component;
import tools.jackson.core.type.TypeReference;
import tools.jackson.databind.ObjectMapper;
import com.seapp.dto.evidence.DirectionEvidenceLinkDto;
import com.seapp.dto.evidence.EvidenceDetailDto;
import com.seapp.dto.evidence.EvidenceSummaryDto;
import com.seapp.dto.evidence.GapEvidenceLinkDto;
import com.seapp.entity.DirectionEvidence;
import com.seapp.entity.Evidence;
import com.seapp.entity.GapEvidence;
import com.seapp.entity.Paper;
import lombok.RequiredArgsConstructor;

@Component
@RequiredArgsConstructor
public class EvidenceMapper {

    private static final TypeReference<Map<String, Object>> OBJECT_MAP = new TypeReference<>() {};
    private final ObjectMapper objectMapper;

    public Map<String, Object> parseLocation(String json) {
        if (json == null || json.isBlank()) {
            return Collections.emptyMap();
        }
        try {
            return objectMapper.readValue(json, OBJECT_MAP);
        } catch (Exception e) {
            return Collections.emptyMap();
        }
    }

    public static String archivedPdfUrl(Evidence evidence, Map<String, Object> location) {
        return location.get("pdfSha256") instanceof String digest && digest.matches("[0-9a-f]{64}")
                ? "/projects/" + evidence.getProject().getId() + "/evidence/" + evidence.getId() + "/pdf"
                : null;
    }

    public EvidenceSummaryDto toSummaryDto(Evidence e, int gapLinksCount, int directionLinksCount) {
        if (e == null) return null;
        Paper paper = e.getPaper();
        var location = new LinkedHashMap<>(parseLocation(e.getSourceLocation()));
        String pdfUrl = archivedPdfUrl(e, location);
        if (pdfUrl != null) location.put("url", pdfUrl);
        return new EvidenceSummaryDto(
                e.getId(),
                e.getProject() != null ? e.getProject().getId() : null,
                paper != null ? paper.getId() : null,
                paper != null ? paper.getTitle() : null,
                paper != null ? paper.getDoi() : null,
                e.getDocument() != null ? e.getDocument().getId() : null,
                e.getChunk() != null ? e.getChunk().getId() : null,
                e.getEvidenceText(),
                location,
                e.getEvidenceType(),
                e.getOriginType(),
                e.getVerificationStatus(),
                e.getConfidenceScore(),
                e.getCreatedAt(),
                gapLinksCount,
                directionLinksCount
        );
    }

    public EvidenceDetailDto toDetailDto(Evidence e, List<GapEvidenceLinkDto> gapLinks, List<DirectionEvidenceLinkDto> directionLinks) {
        if (e == null) return null;
        Paper paper = e.getPaper();
        var location = parseLocation(e.getSourceLocation());
        String pdfUrl = archivedPdfUrl(e, location);
        String sourceUrl = location.get("url") instanceof String url ? url : null;
        return new EvidenceDetailDto(
                e.getId(),
                e.getProject() != null ? e.getProject().getId() : null,
                paper != null ? paper.getId() : null,
                paper != null ? paper.getTitle() : null,
                paper != null ? paper.getDoi() : null,
                pdfUrl != null ? pdfUrl : sourceUrl != null ? sourceUrl : paper != null ? paper.getSourceUrl() : null,
                e.getDocument() != null ? e.getDocument().getId() : null,
                e.getChunk() != null ? e.getChunk().getId() : null,
                e.getEvidenceText(),
                location,
                e.getEvidenceType(),
                e.getOriginType(),
                e.getVerificationStatus(),
                e.getConfidenceScore(),
                e.getCreatedAt(),
                gapLinks != null ? gapLinks : Collections.emptyList(),
                directionLinks != null ? directionLinks : Collections.emptyList()
        );
    }

    public GapEvidenceLinkDto toGapLinkDto(GapEvidence ge) {
        if (ge == null) return null;
        return new GapEvidenceLinkDto(
                ge.getId(),
                ge.getGap() != null ? ge.getGap().getId() : null,
                ge.getGap() != null ? ge.getGap().getTitle() : null,
                ge.getRelationshipType(),
                ge.getExplanation(),
                ge.getCreatedAt()
        );
    }

    public DirectionEvidenceLinkDto toDirectionLinkDto(DirectionEvidence de) {
        if (de == null) return null;
        return new DirectionEvidenceLinkDto(
                de.getId(),
                de.getDirection() != null ? de.getDirection().getId() : null,
                de.getDirection() != null ? de.getDirection().getTitle() : null,
                de.getRelationshipType(),
                de.getExplanation(),
                de.getCreatedAt()
        );
    }
}
