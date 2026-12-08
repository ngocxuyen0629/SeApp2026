package com.seapp.service;

import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.seapp.ai.AiGapVerification;
import com.seapp.client.GapVerificationClient;
import com.seapp.entity.GapVerificationSnapshot;
import com.seapp.repository.GapVerificationSnapshotRepository;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.support.TransactionTemplate;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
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
import com.seapp.exception.GapVerificationException;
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
    private final GapVerificationClient aiClient;
    private final WorkflowEngineService workflow;
    private final GapVerificationSnapshotRepository snapshots;
    private final TransactionTemplate transactions;
    private final EntityManager entityManager;

    private record Prepared(UUID runId, AiGapVerification.Request request) { }

    private ApiException conflict() {
        return new ApiException(ErrorCode.CONFLICT, "Gap verification is already running or its lease expired", HttpStatus.CONFLICT);
    }

    // Explicit short transactions: no database connection/row lock spans the external AI call.
    public GapVerificationReportResponse verify(UUID userId, UUID projectId, UUID gapId) {
        Prepared prepared = transactions.execute(tx -> {
            ResearchProject project = access.requireOwned(userId, projectId);
            entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
            ResearchGap gap = ownedGap(projectId, gapId);
            for (var active : snapshots.findByGapIdAndStatus(gapId, "RUNNING")) {
                if (active.getExpiresAt().isAfter(Instant.now())) throw conflict();
                active.setStatus("FAILED");
                snapshots.saveAndFlush(active);
                agentRunRepository.findById(active.getId()).ifPresent(r -> failRun(r, "Verification lease expired"));
            }
            AgentRun run = agentRunRepository.save(AgentRun.builder().project(project)
                    .workflowType("GAP_VERIFICATION").currentStep("CALL_AI").status(AgentRunStatus.RUNNING)
                    .maxIterations(2).startedAt(Instant.now()).createdAt(Instant.now()).build());
            snapshots.save(GapVerificationSnapshot.builder().id(run.getId()).gapId(gapId).status("RUNNING")
                    .startedAt(Instant.now()).expiresAt(Instant.now().plusSeconds(300)).build());
            return new Prepared(run.getId(), new AiGapVerification.Request(
                    new AiGapVerification.GapInput(gap.getTitle(), gap.getDescription(), gap.getGapType().name()),
                    gapEvidenceInputs(gap), project.getOriginalIdea(), 3, 8,
                    directionRepository.findByGapId(gapId).stream().anyMatch(this::isReusableDraft)));
        });
        try {
            var ai = aiClient.verifyGap(prepared.request(), prepared.runId());
            if (ai == null) throw new GapVerificationException("M6_INVALID_OUTPUT", null);
            return transactions.execute(tx -> {
                var project = access.requireOwned(userId, projectId);
                entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
                var snapshot = snapshots.findById(prepared.runId()).orElseThrow(this::conflict);
                if (!"RUNNING".equals(snapshot.getStatus()) || !snapshot.getExpiresAt().isAfter(Instant.now())) throw conflict();
                var report = persist(ownedGap(projectId, gapId), ai, prepared.runId());
                snapshot.setReportJson(json(report));
                snapshot.setStatus("COMPLETED");
                snapshots.save(snapshot);
                var run = agentRunRepository.findById(prepared.runId()).orElseThrow(this::conflict);
                run.setStatus(AgentRunStatus.COMPLETED);
                run.setCurrentStep("PERSISTED");
                run.setIterationCount(ai.iterations() != null ? ai.iterations() : 0);
                run.setStopReason(ai.stopReason());
                run.setOutputReference(json(Map.of("queries", ai.queries(), "snapshotId", snapshot.getId())));
                run.setCompletedAt(Instant.now());
                agentRunRepository.save(run);
                return report;
            });
        } catch (RuntimeException ex) {
            transactions.executeWithoutResult(tx -> {
                var project = access.requireOwned(userId, projectId);
                entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
                snapshots.findById(prepared.runId()).filter(v -> "RUNNING".equals(v.getStatus())).ifPresent(v -> {
                    v.setStatus("FAILED");
                    snapshots.save(v);
                    agentRunRepository.findById(v.getId()).ifPresent(r -> failRun(r, "Gap verification failed; retry is available"));
                });
            });
            if (ex instanceof GapVerificationException m6) throw m6;
            if (ex instanceof ApiException api) throw api;
            throw new GapVerificationException("M6_PERSISTENCE_ERROR", ex);
        }
    }

    public GapVerificationClient.Progress progress(UUID userId, UUID projectId, UUID gapId) {
        access.requireOwned(userId, projectId);
        ownedGap(projectId, gapId);
        return snapshots.findByGapIdAndStatus(gapId, "RUNNING").stream()
                .filter(snapshot -> snapshot.getExpiresAt().isAfter(Instant.now()))
                .findFirst()
                .map(snapshot -> aiClient.progress(snapshot.getId()))
                .orElse(new GapVerificationClient.Progress("validating"));
    }

    /** The persisted verification report for a gap, rebuilt from the database. */
    @Transactional(readOnly = true)
    public GapVerificationReportResponse getReport(UUID userId, UUID projectId, UUID gapId) {
        access.requireOwned(userId, projectId);
        ResearchGap gap = ownedGap(projectId, gapId);
        var snapshot = snapshots.findFirstByGapIdAndStatusOrderByStartedAtDesc(gapId, "COMPLETED")
                .orElseThrow(() -> new ResourceNotFoundException("No completed M6 report for this gap"));
        var r = readSnapshotReport(snapshot);
        Map<UUID, ResearchDirection> current = new LinkedHashMap<>();
        directionRepository.findByGapId(gapId).forEach(d -> current.put(d.getId(), d));
        List<DirectionReportDto> directions = new ArrayList<>();
        // The snapshot owns display order; only selection state is refreshed from current rows.
        for (var stored : r.directions()) {
            var direction = current.remove(stored.id());
            if (direction != null) directions.add(DirectionReportDto.of(direction));
        }
        current.values().stream().filter(d -> d.getSelectionStatus() == DirectionStatus.SELECTED)
                .sorted(java.util.Comparator.comparing(ResearchDirection::getId))
                .map(DirectionReportDto::of).forEach(directions::add);
        // Older snapshots predate gapType; the gap row is the source of truth for its type.
        return new GapVerificationReportResponse(r.gapId(), r.gapTitle(), r.gapDescription(), gapTypeOf(gap), r.status(),
                r.reasoningSummary(), r.knownLimitations(), r.insufficientEvidence(), r.novelty(),
                r.feasibility(), r.impact(), r.papers(), directions, snapshot.getId());
    }

    private static GapVerificationReportResponse readSnapshotReport(GapVerificationSnapshot snapshot) {
        try {
            return JSON.readValue(snapshot.getReportJson(), GapVerificationReportResponse.class);
        } catch (java.io.IOException ex) {
            throw new IllegalStateException("Invalid persisted M6 report", ex);
        }
    }

    @Transactional
    public void selectDirection(UUID userId, UUID projectId, UUID directionId, boolean selected) {
        var project = access.requireOwned(userId, projectId);
        entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
        ResearchDirection direction = directionRepository.findById(directionId)
                .orElseThrow(() -> new ResourceNotFoundException("Direction not found: " + directionId));
        if (!projectId.equals(direction.getProject().getId())) {
            throw new ResourceNotFoundException("Direction not found: " + directionId);
        }
        if (selected) {
            for (ResearchDirection previous : directionRepository.findByProjectIdAndSelectionStatus(projectId, DirectionStatus.SELECTED)) {
                previous.setSelectionStatus(DirectionStatus.PROPOSED);
                previous.setSelectedAt(null);
                directionRepository.save(previous);
            }
        }
        direction.setSelectionStatus(selected ? DirectionStatus.SELECTED : DirectionStatus.PROPOSED);
        direction.setSelectedAt(selected ? Instant.now() : null);
        directionRepository.save(direction);
        if (selected) workflow.autoAdvanceIfEligible(projectId, com.seapp.enums.JourneyStage.DIRECTION_SELECTION);
    }

    // ---- persistence ---------------------------------------------------------------------------

    private GapVerificationReportResponse persist(ResearchGap gap, AiGapVerification.Response ai, UUID runId) {
        List<ReportPaperDto> papers = new ArrayList<>();
        List<DirectionReportDto> directions = new ArrayList<>();
        boolean unverifiedDrafts = "NO_SEARCH_RESULTS".equals(ai.stopReason());
        var existingDirections = directionRepository.findByGapId(gap.getId()).stream()
                .filter(d -> d.getSelectionStatus() == DirectionStatus.SELECTED
                        || (unverifiedDrafts && isReusableDraft(d)))
                .map(DirectionReportDto::of).toList();

        List<Evidence> saved = new ArrayList<>();
        for (AiGapVerification.FoundPaper p : ai.papers()) {
            Map<String, Object> provenance = new LinkedHashMap<>();
            provenance.put("m6RunId", runId.toString());
            provenance.put("provider", p.provider());
            if (p.externalId() != null) provenance.put("externalId", p.externalId());
            provenance.put("title", p.title());
            if (p.year() != null) provenance.put("year", p.year());
            if (p.venue() != null) provenance.put("venue", p.venue());
            if (p.doi() != null) provenance.put("doi", p.doi());
            if (p.url() != null) provenance.put("url", p.url());
            provenance.put("abstractOnly", p.pdfPage() == null && p.sectionUrl() == null);
            provenance.put("stance", stance(p));
            provenance.put("claim", p.claim() == null ? "" : p.claim());
            if (p.quote() != null) provenance.put("quote", p.quote());
            if (p.pdfPage() != null) {
                provenance.put("pdfPage", p.pdfPage());
                provenance.put("location", "PDF p. " + p.pdfPage());
            }
            if (p.sectionUrl() != null) {
                provenance.put("sectionUrl", p.sectionUrl());
                provenance.put("location", p.location());
            }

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
            papers.add(ReportPaperDto.of(p, evidence.getId()));
        }

        List<Evidence> contradicting = saved.stream()
                .filter(e -> e.getEvidenceType() == EvidenceType.CONTRADICTING_EVIDENCE).toList();
        List<Evidence> supporting = saved.stream()
                .filter(e -> e.getEvidenceType() == EvidenceType.SUPPORTING_EVIDENCE).toList();

        gap.setVerificationStatus(GapVerificationStatus.valueOf(ai.verdict()));
        gap.setReasoningSummary(ai.reasoningSummary());
        gap.setKnownLimitations(json(ai.knownLimitations()));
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
                    .noveltyScore(unverifiedDrafts ? null : score(d.novelty()))
                    .feasibilityScore(score(d.feasibility()))
                    .impactScore(score(d.impact()))
                    .totalScore(unverifiedDrafts ? null : total(d))
                    .scoreMethod(json(Map.of(
                            "novelty", unverifiedDrafts ? "" : rationaleOf(d.novelty()),
                            "feasibility", rationaleOf(d.feasibility()),
                            "impact", rationaleOf(d.impact()),
                            "unverifiedDraft", unverifiedDrafts)))
                    .selectionStatus(DirectionStatus.PROPOSED)
                    .createdAt(Instant.now())
                    .build());

            directions.add(DirectionReportDto.of(direction));
            for (Evidence evidence : contradicting) {
                directionEvidenceRepository.save(DirectionEvidence.builder()
                        .direction(direction)
                        .evidence(evidence)
                        .relationshipType(RelationType.CONTRADICTING)
                        .explanation("Evidence found while validating the gap")
                        .createdAt(Instant.now())
                        .build());
            }
        }
        directions.addAll(existingDirections);
        return new GapVerificationReportResponse(gap.getId(), gap.getTitle(), gap.getDescription(), gapTypeOf(gap),
                ai.verdict(), ai.reasoningSummary(), ai.knownLimitations(), Boolean.TRUE.equals(ai.insufficientEvidence()),
                scoreOf(gap.getNoveltyAssessment()), scoreOf(gap.getFeasibilityAssessment()),
                scoreOf(gap.getImpactAssessment()), papers, directions, runId);
    }

    // ---- helpers -------------------------------------------------------------------------------

    private boolean isReusableDraft(ResearchDirection direction) {
        return direction.getSelectionStatus() != DirectionStatus.REJECTED
                && (direction.getScoreMethod() == null || DirectionReportDto.isUnverifiedDraft(direction));
    }

    private static String gapTypeOf(ResearchGap gap) {
        return gap.getGapType() == null ? null : gap.getGapType().name();
    }

    private ResearchGap ownedGap(UUID projectId, UUID gapId) {
        return gapRepository.findById(gapId)
                .filter(g -> projectId.equals(g.getProject().getId()))
                .orElseThrow(() -> new ResourceNotFoundException("Gap not found: " + gapId));
    }

    private List<AiGapVerification.EvidenceIn> gapEvidenceInputs(ResearchGap gap) {
        return gapEvidenceRepository.findByGapId(gap.getId()).stream()
                .filter(l -> !isM6Evidence(l.getEvidence()))
                .map(link -> {
                    Evidence evidence = link.getEvidence();
                    return new AiGapVerification.EvidenceIn(evidence.getEvidenceText(),
                            evidence.getPaper() == null ? null : evidence.getPaper().getTitle());
                })
                .toList();
    }

    private boolean isM6Evidence(Evidence evidence) {
        if (evidence.getSourceLocation() == null) return false;
        try {
            return JSON.readValue(evidence.getSourceLocation(), JSON_MAP).containsKey("m6RunId");
        } catch (java.io.IOException ex) {
            return false;
        }
    }

    private BigDecimal total(AiGapVerification.Direction d) {
        var n = score(d.novelty()); var f = score(d.feasibility()); var i = score(d.impact());
        return n == null || f == null || i == null ? null : n.add(f).add(i);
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
        return a == null || a.value() == null ? null : BigDecimal.valueOf(a.value());
    }

    private String rationaleOf(AiGapVerification.Assessment a) {
        return a == null || a.rationale() == null ? "" : a.rationale();
    }

    private String assessmentJson(AiGapVerification.Assessment a) {
        return a == null ? null : json(a);
    }

    private String summary(int contradicting, int supporting) {
        return "Validation found " + contradicting + " contradicting and "
                + supporting + " supporting evidence item(s).";
    }

    private String json(Object value) {
        try {
            return JSON.writeValueAsString(value);
        } catch (Exception ex) {
            throw new IllegalStateException("Cannot serialize M6 report", ex);
        }
    }

    private void failRun(AgentRun run, String message) {
        run.setStatus(AgentRunStatus.FAILED);
        run.setErrorSummary(message);
        run.setCompletedAt(Instant.now());
        agentRunRepository.save(run);
    }
}
