package com.seapp.ai;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import com.fasterxml.jackson.annotation.JsonIgnoreProperties;
import com.fasterxml.jackson.annotation.JsonInclude;
import tools.jackson.databind.JsonNode;

/** Contract of the AI service endpoint POST /api/v1/gaps/generate (M5). See docs/m5-api.md. */
public final class AiGapGeneration {
    private AiGapGeneration() {
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Request(UUID runId, int maxGaps, Context context, List<PaperInput> papers) {
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record Context(String originalIdea, String domain, UUID profileId, Integer profileVersion,
            Map<String, Object> profileData, boolean profileMissing, String clarificationStatus) {
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record PaperInput(UUID paperId, String title, UUID analysisId, int analysisVersion, String scope,
            RelatedWork relatedWork, Map<String, Object> fields, List<SourceEvidence> evidence) {
    }

    public record RelatedWork(String value, boolean reported, List<UUID> evidenceIds) {
    }

    @JsonInclude(JsonInclude.Include.NON_NULL)
    public record SourceEvidence(UUID evidenceId, String field, String text, String location, String type,
            String verificationStatus) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Response(String model, String promptVersion, String graphVersion, List<String> warnings,
            String noGapReason, List<TraceEntry> workflowTrace, List<Gap> gaps) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Gap(String title, String description, String gapType, String claimOrigin, String reasoningSummary,
            List<String> knownLimitations, JsonNode verificationBrief, List<EvidenceLink> evidenceLinks,
            List<Question> questions, List<Direction> potentialDirections) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record EvidenceLink(UUID evidenceId, String relation, String explanation) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Question(String text, String rationale) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Direction(String title, String rationale, String proposedMethod, Integer questionIndex,
            List<CitationAnchor> citationAnchors) {
        public Direction(String title, String rationale, String proposedMethod, Integer questionIndex) {
            this(title, rationale, proposedMethod, questionIndex, List.of());
        }
    }

    public record CitationAnchor(String text, List<UUID> evidenceIds) {
    }

    @JsonIgnoreProperties(ignoreUnknown = true)
    public record TraceEntry(int order, String node, int attempt, String status, Instant startedAt,
            Instant completedAt, Long durationMs, JsonNode output, String errorCode) {
    }

    /** Body of a failed run: {runId, errorCode, message, graphVersion, workflowTrace}. */
    @JsonIgnoreProperties(ignoreUnknown = true)
    public record Failure(String errorCode, String message, List<TraceEntry> workflowTrace) {
    }
}
