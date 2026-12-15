package com.seapp.service;

import java.math.BigDecimal;
import java.text.Normalizer;
import java.time.Instant;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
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
        return verify(userId, projectId, gapId, null);
    }

    public GapVerificationReportResponse verify(UUID userId, UUID projectId, UUID gapId,
            java.util.function.Consumer<String> progress) {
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
            var currentDirections = directionRepository.findByGapId(gapId);
            return new Prepared(run.getId(), new AiGapVerification.Request(
                    new AiGapVerification.GapInput(gap.getTitle(), gap.getDescription(), gap.getGapType().name()),
                    gapEvidenceInputs(gap), project.getOriginalIdea(), 3, 8,
                    currentDirections.stream().anyMatch(this::isReusableDraft),
                    currentDirections.stream().filter(d -> d.getSelectionStatus() != DirectionStatus.REJECTED)
                            .map(GapVerificationService::directionInput).toList(), discoveryQuestions(gap)));
        });
        try {
            var ai = progress == null ? aiClient.verifyGap(prepared.request(), prepared.runId())
                    : aiClient.verifyGap(prepared.request(), prepared.runId(), progress);
            if (ai == null) throw new GapVerificationException("M6_INVALID_OUTPUT", null);
            if (progress != null) progress.accept("saving_verification");
            return transactions.execute(tx -> {
                var project = access.requireOwned(userId, projectId);
                entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
                var snapshot = snapshots.findById(prepared.runId()).orElseThrow(this::conflict);
                if (!"RUNNING".equals(snapshot.getStatus()) || !snapshot.getExpiresAt().isAfter(Instant.now())) throw conflict();
                var report = persist(ownedGap(projectId, gapId), ai, prepared);
                ObjectNode snapshotJson = JSON.valueToTree(report);
                // Older QA backends still read these shared snapshots with a strict report schema.
                snapshotJson.remove("citationAnchors");
                snapshotJson.path("directions").forEach(node -> {
                    if (node instanceof ObjectNode direction) direction.remove("citationAnchors");
                });
                snapshot.setReportJson(json(snapshotJson));
                snapshot.setStatus("COMPLETED");
                snapshots.save(snapshot);
                var run = agentRunRepository.findById(prepared.runId()).orElseThrow(this::conflict);
                run.setStatus(AgentRunStatus.COMPLETED);
                run.setCurrentStep("PERSISTED");
                run.setIterationCount(ai.iterations() != null ? ai.iterations() : 0);
                run.setStopReason(ai.stopReason());
                run.setOutputReference(json(Map.of("queries", ai.queries(), "snapshotId", snapshot.getId(),
                        "citationAnchors", report.citationAnchors())));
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
                r.feasibility(), r.impact(), r.papers(), directions, snapshot.getId(),
                r.citationAnchors() != null ? r.citationAnchors() : readCitationAnchors(snapshot.getId()));
    }

    private List<GapVerificationReportResponse.CitationAnchor> readCitationAnchors(UUID runId) {
        var output = agentRunRepository.findById(runId).map(AgentRun::getOutputReference);
        if (output.isEmpty()) return List.of();
        try {
            var anchors = JSON.readTree(output.get()).path("citationAnchors");
            if (!anchors.isArray()) return List.of();
            return JSON.readerForListOf(GapVerificationReportResponse.CitationAnchor.class).readValue(anchors);
        } catch (java.io.IOException ex) {
            throw new IllegalStateException("Invalid M6 citation anchors", ex);
        }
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

    private GapVerificationReportResponse persist(ResearchGap gap, AiGapVerification.Response ai, Prepared prepared) {
        UUID runId = prepared.runId();
        List<ReportPaperDto> papers = new ArrayList<>();
        List<DirectionReportDto> directions = new ArrayList<>();
        boolean noSearchResults = "NO_SEARCH_RESULTS".equals(ai.stopReason());
        var currentDirections = directionRepository.findByGapId(gap.getId());
        var existingDirections = currentDirections.stream()
                .filter(d -> d.getSelectionStatus() == DirectionStatus.SELECTED
                        || (noSearchResults && isReusableDraft(d)))
                .map(DirectionReportDto::of).toList();
        var knownDirections = new ArrayList<>(currentDirections.stream()
                .filter(d -> d.getSelectionStatus() != DirectionStatus.REJECTED)
                .map(GapVerificationService::directionInput).toList());
        boolean firstProposal = knownDirections.isEmpty();
        boolean counterexampleConfirmed = "COUNTEREXAMPLE_CONFIRMED".equals(ai.stopReason());
        var proposals = new ArrayList<AiGapVerification.Direction>();
        var proposedDirections = counterexampleConfirmed || ai.directions() == null
                ? List.<AiGapVerification.Direction>of() : ai.directions();
        for (var proposal : proposedDirections) {
            if (proposal == null || directionText(proposal.title()).isEmpty()
                    || directionText(proposal.researchQuestion()).isEmpty() || proposal.title().length() > 500) continue;
            var candidate = new AiGapVerification.ExistingDirection(proposal.title(), proposal.researchQuestion(), proposal.method());
            if (knownDirections.stream().anyMatch(existing -> sameDirection(existing, candidate))) continue;
            knownDirections.add(candidate);
            proposals.add(proposal);
            if (proposals.size() == 3) break;
        }
        boolean fallback = firstProposal && proposals.isEmpty() && !counterexampleConfirmed;
        if (fallback) {
            proposals.add(new AiGapVerification.Direction(
                    "Pilot study to assess the gap",
                    "What does a small, direct study find about this proposed gap: " + gap.getTitle() + "?",
                    gap.getDescription(),
                    "Run a small pilot in the gap's setting. Define one observable outcome, collect direct evidence "
                            + "on that outcome, and compare it with the findings of the prior studies.",
                    List.of(), "Estimate whether a larger study is warranted.",
                    List.of("The pilot does not establish that the gap exists."), null, null, null));
        }
        boolean unverifiedDrafts = fallback || noSearchResults || Boolean.TRUE.equals(ai.insufficientEvidence());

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

        var citationSources = citationSources(prepared.request().gapEvidence(), papers);
        for (AiGapVerification.Direction d : proposals) {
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
                            "unverifiedDraft", unverifiedDrafts,
                            "citationAnchors", directionCitations(d, citationSources))))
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
        var passages = new ArrayList<String>();
        passages.add(ai.reasoningSummary());
        if (ai.knownLimitations() != null) passages.addAll(ai.knownLimitations());
        return new GapVerificationReportResponse(gap.getId(), gap.getTitle(), gap.getDescription(), gapTypeOf(gap),
                ai.verdict(), ai.reasoningSummary(), ai.knownLimitations(), Boolean.TRUE.equals(ai.insufficientEvidence()),
                scoreOf(gap.getNoveltyAssessment()), scoreOf(gap.getFeasibilityAssessment()),
                scoreOf(gap.getImpactAssessment()), papers, directions, runId,
                resolveCitations(ai.citationAnchors(), citationSources, passages));
    }

    private static Map<String, UUID> citationSources(List<AiGapVerification.EvidenceIn> original, List<ReportPaperDto> checked) {
        Map<String, UUID> allowed = new LinkedHashMap<>();
        for (int i = 0; i < original.size(); i++) {
            var source = original.get(i);
            if (source.evidenceId() != null && source.text() != null && !source.text().isBlank()) {
                allowed.put("E" + (i + 1), source.evidenceId());
            }
        }
        for (int i = 0; i < checked.size(); i++) {
            var source = checked.get(i);
            if (source.quote() != null && !source.quote().isBlank()) allowed.put("P" + (i + 1), source.evidenceId());
        }
        return allowed;
    }

    private static List<GapVerificationReportResponse.CitationAnchor> directionCitations(AiGapVerification.Direction direction,
            Map<String, UUID> sources) {
        var passages = new ArrayList<String>();
        passages.add(direction.rationale());
        passages.add(direction.method());
        passages.add(direction.contribution());
        if (direction.resources() != null) passages.addAll(direction.resources());
        if (direction.uncertainties() != null) passages.addAll(direction.uncertainties());
        return resolveCitations(direction.citationAnchors(), sources, passages);
    }

    private static List<GapVerificationReportResponse.CitationAnchor> resolveCitations(
            List<AiGapVerification.CitationAnchor> anchors, Map<String, UUID> allowed, List<String> passages) {
        if (anchors == null || anchors.isEmpty()) return List.of();
        var resolved = new ArrayList<GapVerificationReportResponse.CitationAnchor>();
        for (var anchor : anchors) {
            if (anchor == null || anchor.text() == null || anchor.text().isBlank() || anchor.evidenceIds() == null) continue;
            var matches = passages.stream().filter(text -> text != null && text.contains(anchor.text())).toList();
            if (matches.size() != 1 || matches.getFirst().indexOf(anchor.text()) != matches.getFirst().lastIndexOf(anchor.text())) continue;
            var ids = anchor.evidenceIds().stream().map(allowed::get).filter(Objects::nonNull).distinct().toList();
            if (!ids.isEmpty()) resolved.add(new GapVerificationReportResponse.CitationAnchor(anchor.text(), ids));
        }
        return resolved;
    }

    // ---- helpers -------------------------------------------------------------------------------

    private static AiGapVerification.ExistingDirection directionInput(ResearchDirection direction) {
        return new AiGapVerification.ExistingDirection(
                Objects.toString(direction.getTitle(), ""),
                direction.getResearchQuestion() == null ? "" : Objects.toString(direction.getResearchQuestion().getQuestionText(), ""),
                Objects.toString(direction.getProposedMethod(), ""));
    }

    private static String directionText(String value) {
        return Normalizer.normalize(Objects.toString(value, ""), Normalizer.Form.NFKC)
                .toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}\\p{M}\\p{N}]+", " ").strip();
    }

    private static boolean sameDirection(AiGapVerification.ExistingDirection left, AiGapVerification.ExistingDirection right) {
        // shortcut: normalized text catches formatting duplicates; the proposal prompt handles semantic paraphrases.
        String leftMethod = directionText(left.method());
        String rightMethod = directionText(right.method());
        String leftQuestion = directionText(left.researchQuestion());
        String rightQuestion = directionText(right.researchQuestion());
        boolean sameQuestion = leftQuestion.isEmpty() || rightQuestion.isEmpty()
                ? directionText(left.title()).equals(directionText(right.title()))
                : leftQuestion.equals(rightQuestion);
        return (leftMethod.isEmpty() || rightMethod.isEmpty() || leftMethod.equals(rightMethod))
                && sameQuestion;
    }

    private boolean isReusableDraft(ResearchDirection direction) {
        return direction.getSelectionStatus() != DirectionStatus.REJECTED
                && (!DirectionReportDto.isVerificationProposal(direction) || DirectionReportDto.isUnverifiedDraft(direction));
    }

    private static String gapTypeOf(ResearchGap gap) {
        return gap.getGapType() == null ? null : gap.getGapType().name();
    }

    private ResearchGap ownedGap(UUID projectId, UUID gapId) {
        return gapRepository.findById(gapId)
                .filter(g -> projectId.equals(g.getProject().getId()))
                .orElseThrow(() -> new ResourceNotFoundException("Gap not found: " + gapId));
    }

    private List<String> discoveryQuestions(ResearchGap gap) {
        if (gap.getVerificationBrief() == null) return List.of();
        try {
            var questions = new ArrayList<String>();
            for (var item : JSON.readTree(gap.getVerificationBrief()).path("verificationQuestions")) {
                var question = item.path("question");
                if (question.isTextual() && !question.asText().isBlank()) questions.add(question.asText());
            }
            return questions;
        } catch (JsonProcessingException e) {
            return List.of();
        }
    }

    private List<AiGapVerification.EvidenceIn> gapEvidenceInputs(ResearchGap gap) {
        return gapEvidenceRepository.findByGapId(gap.getId()).stream()
                .filter(l -> !isM6Evidence(l.getEvidence()))
                .map(link -> {
                    Evidence evidence = link.getEvidence();
                    return new AiGapVerification.EvidenceIn(evidence.getEvidenceText(),
                            evidence.getPaper() == null ? null : evidence.getPaper().getTitle(),
                            evidence.getPaper() != null && evidence.getOriginType() == EvidenceOrigin.PAPER
                                    ? evidence.getId() : null);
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
