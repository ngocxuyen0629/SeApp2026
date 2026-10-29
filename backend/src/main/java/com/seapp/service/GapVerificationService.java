package com.seapp.service;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.client.RestClientException;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.seapp.ai.AiGapVerification;
import com.seapp.client.AiServiceClient;
import com.seapp.dto.verification.DirectionReportDto;
import com.seapp.dto.verification.GapVerificationReportResponse;
import com.seapp.dto.verification.ReportPaperDto;
import com.seapp.dto.verification.ScoreAssessmentDto;
import com.seapp.entity.AgentRun;
import com.seapp.entity.DirectionEvidence;
import com.seapp.entity.Evidence;
import com.seapp.entity.GapEvidence;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.ResearchQuestion;
import com.seapp.enums.AgentRunStatus;
import com.seapp.enums.DirectionStatus;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.QuestionStatus;
import com.seapp.enums.RelationType;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.AgentRunRepository;
import com.seapp.repository.DirectionEvidenceRepository;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.GapEvidenceRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchQuestionRepository;

import lombok.RequiredArgsConstructor;

/**
 * M6: verifies one research gap against counter-evidence found by the AI service,
 * then proposes research directions. All AI reasoning happens in Python; this
 * service owns access control, persistence and provenance bookkeeping.
 */
@Service
@RequiredArgsConstructor
public class GapVerificationService {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final TypeReference<Map<String, Object>> JSON_MAP = new TypeReference<>() { };

    private static final Map<String, EvidenceType> STANCE_TYPES = Map.of(
            "SUPPORTING", EvidenceType.SUPPORTING_EVIDENCE,
            "CONTRADICTING", EvidenceType.CONTRADICTING_EVIDENCE,
            "CONTEXTUAL", EvidenceType.CONTEXTUAL_EVIDENCE);

    private static final Map<String, RelationType> STANCE_RELATIONS = Map.of(
            "SUPPORTING", RelationType.SUPPORTING,
            "CONTRADICTING", RelationType.CONTRADICTING,
            "CONTEXTUAL", RelationType.CONTEXTUAL);

    private final ProjectAccessService access;
    private final ResearchGapRepository gapRepository;
    private final GapEvidenceRepository gapEvidenceRepository;
    private final EvidenceRepository evidenceRepository;
    private final ResearchDirectionRepository directionRepository;
    private final ResearchQuestionRepository questionRepository;
    private final DirectionEvidenceRepository directionEvidenceRepository;
    private final AgentRunRepository agentRunRepository;
    private final AiServiceClient aiClient;

    @Transactional
    public GapVerificationReportResponse verify(UUID userId, UUID projectId, UUID gapId) {
        ResearchProject project = access.requireOwned(userId, projectId);
        ResearchGap gap = ownedGap(projectId, gapId);

        AgentRun run = agentRunRepository.save(AgentRun.builder()
                .project(project)
                .workflowType("GAP_VERIFICATION")
                .currentStep("CALL_AI")
                .status(AgentRunStatus.RUNNING)
                .maxIterations(1)
                .inputReference(json(Map.of("gapId", gapId.toString())))
                .startedAt(Instant.now())
                .createdAt(Instant.now())
                .build());

        AiGapVerification.Response ai;
        try {
            ai = aiClient.verifyGap(new AiGapVerification.Request(
                    gap.getTitle(), gap.getDescription(), gap.getGapType().name(),
                    gapEvidenceInputs(gap), project.getOriginalIdea(), 3, 8));
        } catch (RestClientException ex) {
            failRun(run, "AI service không kiểm chứng được gap: " + ex.getMessage());
            throw new AiServiceException("AI service không kiểm chứng được gap: " + ex.getMessage(), ex);
        }
        if (ai == null) {
            failRun(run, "AI service trả về kết quả rỗng");
            throw new AiServiceException("AI service trả về kết quả rỗng", null);
        }

        persist(gap, ai);
        run.setStatus(AgentRunStatus.COMPLETED);
        run.setCurrentStep("PERSISTED");
        run.setIterationCount(ai.iterations() != null ? ai.iterations() : 0);
        run.setOutputReference(json(Map.of("stopReason", ai.stopReason() == null ? "" : ai.stopReason())));
        run.setCompletedAt(Instant.now());
        agentRunRepository.save(run);

        return report(gap, ai.papers());
    }

    /** The persisted verification report for a gap, rebuilt from the database. */
    @Transactional(readOnly = true)
    public GapVerificationReportResponse getReport(UUID userId, UUID projectId, UUID gapId) {
        ResearchGap gap = ownedGap(projectId, gapId);
        return report(gap, null);
    }

    @Transactional
    public void selectDirection(UUID userId, UUID projectId, UUID directionId, boolean selected) {
        access.requireOwned(userId, projectId);
        ResearchDirection direction = directionRepository.findById(directionId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy hướng nghiên cứu: " + directionId));
        if (!projectId.equals(direction.getProject().getId())) {
            throw new ResourceNotFoundException("Không tìm thấy hướng nghiên cứu: " + directionId);
        }
        direction.setSelectionStatus(selected ? DirectionStatus.SELECTED : DirectionStatus.PROPOSED);
        direction.setSelectedAt(selected ? Instant.now() : null);
        directionRepository.save(direction);
    }

    // ---- persistence ---------------------------------------------------------------------------

    private void persist(ResearchGap gap, AiGapVerification.Response ai) {
        // One verification run replaces the previous one; direction_evidence cascades on delete.
        directionRepository.deleteAll(directionRepository.findByGapId(gap.getId()));

        List<Evidence> saved = new ArrayList<>();
        for (AiGapVerification.FoundPaper p : ai.papers()) {
            Map<String, Object> provenance = new LinkedHashMap<>();
            provenance.put("provider", p.provider());
            if (p.externalId() != null) provenance.put("externalId", p.externalId());
            provenance.put("title", p.title());
            if (p.year() != null) provenance.put("year", p.year());
            if (p.venue() != null) provenance.put("venue", p.venue());
            if (p.doi() != null) provenance.put("doi", p.doi());
            if (p.url() != null) provenance.put("url", p.url());
            provenance.put("abstractOnly", p.quote() == null);
            provenance.put("stance", stance(p));
            provenance.put("claim", p.claim() == null ? "" : p.claim());
            if (p.quote() != null) provenance.put("quote", p.quote());

            Evidence evidence = evidenceRepository.save(Evidence.builder()
                    .project(gap.getProject())
                    .evidenceText(p.claim())
                    .sourceLocation(json(provenance))
                    .evidenceType(STANCE_TYPES.getOrDefault(stance(p), EvidenceType.OTHER))
                    .originType(EvidenceOrigin.AI_INFERENCE)
                    .verificationStatus(EvidenceVerificationStatus.UNVERIFIED)
                    .confidenceScore(p.confidence() != null ? BigDecimal.valueOf(p.confidence()) : null)
                    .createdAt(Instant.now())
                    .build());
            gapEvidenceRepository.save(GapEvidence.builder()
                    .gap(gap)
                    .evidence(evidence)
                    .relationshipType(STANCE_RELATIONS.getOrDefault(stance(p), RelationType.CONTEXTUAL))
                    .explanation(p.claim())
                    .createdAt(Instant.now())
                    .build());
            saved.add(evidence);
        }

        List<Evidence> contradicting = saved.stream()
                .filter(e -> e.getEvidenceType() == EvidenceType.CONTRADICTING_EVIDENCE).toList();
        List<Evidence> supporting = saved.stream()
                .filter(e -> e.getEvidenceType() == EvidenceType.SUPPORTING_EVIDENCE).toList();

        gap.setVerificationStatus(GapVerificationStatus.valueOf(ai.verdict()));
        gap.setReasoningSummary(ai.reasoningSummary());
        gap.setKnownLimitations(String.join("\n", ai.knownLimitations()));
        gap.setNoveltyAssessment(assessmentJson(ai.novelty()));
        gap.setFeasibilityAssessment(assessmentJson(ai.feasibility()));
        gap.setImpactAssessment(assessmentJson(ai.impact()));
        gap.setReviewedAt(Instant.now());
        gapRepository.save(gap);

        for (AiGapVerification.Direction d : ai.directions()) {
            ResearchQuestion question = questionRepository.save(ResearchQuestion.builder()
                    .project(gap.getProject())
                    .gap(gap)
                    .questionText(d.researchQuestion())
                    .rationale(d.rationale())
                    .status(QuestionStatus.PROPOSED)
                    .createdBy("AI")
                    .createdAt(Instant.now())
                    .build());

            ResearchDirection direction = directionRepository.save(ResearchDirection.builder()
                    .project(gap.getProject())
                    .gap(gap)
                    .researchQuestion(question)
                    .title(d.title())
                    .problemStatement(d.rationale())
                    .rationale(d.rationale())
                    .proposedMethod(d.method())
                    .requiredDataResources(json(d.resources()))
                    .expectedContribution(d.contribution())
                    .remainingUncertainties(join(d.uncertainties()))
                    .counterEvidenceSummary(summary(contradicting.size(), supporting.size()))
                    .noveltyScore(score(d.novelty()))
                    .feasibilityScore(score(d.feasibility()))
                    .impactScore(score(d.impact()))
                    .totalScore(score(d.novelty()).add(score(d.feasibility())).add(score(d.impact())))
                    .scoreMethod(json(Map.of(
                            "novelty", rationaleOf(d.novelty()),
                            "feasibility", rationaleOf(d.feasibility()),
                            "impact", rationaleOf(d.impact()))))
                    .selectionStatus(DirectionStatus.PROPOSED)
                    .createdAt(Instant.now())
                    .build());

            for (Evidence evidence : contradicting) {
                directionEvidenceRepository.save(DirectionEvidence.builder()
                        .direction(direction)
                        .evidence(evidence)
                        .relationshipType(RelationType.CONTRADICTING)
                        .explanation("Bằng chứng thu được khi kiểm chứng gap")
                        .createdAt(Instant.now())
                        .build());
            }
        }
    }

    // ---- report --------------------------------------------------------------------------------

    /** ai is null when the report is rebuilt from the DB instead of from a fresh response. */
    private GapVerificationReportResponse report(ResearchGap gap, List<AiGapVerification.FoundPaper> aiPapers) {
        List<Evidence> runRows = runEvidence(gap.getId());
        List<ReportPaperDto> papers = new ArrayList<>();
        if (aiPapers != null) {
            Map<String, UUID> evidenceIds = evidenceIdsByTitle(runRows);
            papers.addAll(aiPapers.stream()
                    .map(p -> ReportPaperDto.of(p, evidenceIds.get(p.title())))
                    .toList());
        } else {
            papers.addAll(runRows.stream().map(ReportPaperDto::fromEntity).toList());
        }
        return new GapVerificationReportResponse(
                gap.getId(), gap.getTitle(), gap.getDescription(),
                gap.getVerificationStatus().name(),
                gap.getReasoningSummary(), splitLines(gap.getKnownLimitations()),
                papers.isEmpty(),
                scoreOf(gap.getNoveltyAssessment()), scoreOf(gap.getFeasibilityAssessment()),
                scoreOf(gap.getImpactAssessment()),
                papers, directions(gap.getId()));
    }

    private List<DirectionReportDto> directions(UUID gapId) {
        return directionRepository.findByGapId(gapId).stream()
                .map(DirectionReportDto::of)
                .toList();
    }

    private Map<String, UUID> evidenceIdsByTitle(List<Evidence> rows) {
        Map<String, UUID> ids = new HashMap<>();
        for (Evidence e : rows) {
            if (e.getSourceLocation() == null) continue;
            try {
                Map<String, Object> loc = JSON.readValue(e.getSourceLocation(), JSON_MAP);
                if (loc.get("title") != null) ids.put(String.valueOf(loc.get("title")), e.getId());
                if (loc.get("externalId") != null) ids.put(String.valueOf(loc.get("externalId")), e.getId());
            } catch (Exception ignored) {
                // provenance jsonb is written by this service; nothing else parses it
            }
        }
        return ids;
    }

    private List<Evidence> runEvidence(UUID gapId) {
        return gapEvidenceRepository.findByGapId(gapId).stream()
                .map(GapEvidence::getEvidence)
                .filter(e -> e.getOriginType() == EvidenceOrigin.AI_INFERENCE)
                .collect(Collectors.toList());
    }

    // ---- helpers -------------------------------------------------------------------------------

    private ResearchGap ownedGap(UUID projectId, UUID gapId) {
        return gapRepository.findById(gapId)
                .filter(g -> projectId.equals(g.getProject().getId()))
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy khoảng trống nghiên cứu: " + gapId));
    }

    private List<AiGapVerification.EvidenceIn> gapEvidenceInputs(ResearchGap gap) {
        return gapEvidenceRepository.findByGapId(gap.getId()).stream()
                .map(l -> new AiGapVerification.EvidenceIn(l.getEvidence().getEvidenceText(), null))
                .toList();
    }

    private String stance(AiGapVerification.FoundPaper p) {
        return p.stance() == null ? "CONTEXTUAL" : p.stance();
    }

    private ScoreAssessmentDto scoreOf(String json) {
        try {
            Map<String, Object> m = JSON.readValue(json, JSON_MAP);
            Object value = m.get("value");
            return new ScoreAssessmentDto(
                    value == null ? null : Integer.valueOf(String.valueOf(value)),
                    m.get("rationale") == null ? null : String.valueOf(m.get("rationale")));
        } catch (Exception ex) {
            return null;
        }
    }

    private List<String> splitLines(String text) {
        return text == null || text.isBlank() ? List.of() : List.of(text.split("\\r?\\n"));
    }

    private String join(List<String> items) {
        return String.join("\n", items == null ? List.of() : items);
    }

    private BigDecimal score(AiGapVerification.Assessment a) {
        return BigDecimal.valueOf(a == null || a.value() == null ? 3 : a.value());
    }

    private String rationaleOf(AiGapVerification.Assessment a) {
        return a == null || a.rationale() == null ? "" : a.rationale();
    }

    private String assessmentJson(AiGapVerification.Assessment a) {
        if (a == null) return null;
        return json(Map.of("value", a.value() == null ? 3 : a.value(), "rationale", rationaleOf(a)));
    }

    private String summary(int contradicting, int supporting) {
        return "Khi kiểm chứng: " + contradicting + " bằng chứng phản bác, "
                + supporting + " bằng chứng hỗ trợ.";
    }

    private String json(Object value) {
        try {
            return JSON.writeValueAsString(value);
        } catch (Exception ex) {
            return null;
        }
    }

    private void failRun(AgentRun run, String message) {
        run.setStatus(AgentRunStatus.FAILED);
        run.setErrorSummary(message);
        run.setCompletedAt(Instant.now());
        agentRunRepository.save(run);
    }
}
