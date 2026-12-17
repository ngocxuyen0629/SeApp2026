package com.seapp.service;

import java.nio.charset.StandardCharsets;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import com.seapp.client.WorkflowCheckpoint;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Consumer;
import java.util.stream.Collectors;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.seapp.ai.AiGapGeneration;
import com.seapp.client.AiServiceClient;
import com.seapp.dto.gap.DirectionDto;
import com.seapp.dto.verification.DirectionReportDto;
import com.seapp.dto.gap.GapDto;
import com.seapp.entity.AgentRun;
import com.seapp.entity.AgentStepLog;
import com.seapp.entity.Evidence;
import com.seapp.entity.GapEvidence;
import com.seapp.entity.PaperAnalysis;
import com.seapp.entity.ProblemProfile;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.ResearchQuestion;
import com.seapp.enums.AgentRunStatus;
import com.seapp.enums.AgentStepStatus;
import com.seapp.enums.AnalysisScope;
import com.seapp.enums.DirectionStatus;
import com.seapp.enums.ExtractionStatus;
import com.seapp.enums.GapOrigin;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.RelationType;
import com.seapp.enums.RelevanceStatus;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.AgentRunRepository;
import com.seapp.repository.AgentStepLogRepository;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.GapEvidenceRepository;
import com.seapp.repository.PaperAnalysisRepository;
import com.seapp.repository.ProblemProfileRepository;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchDirectionRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.ResearchQuestionRepository;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * M5 integration: snapshots the project's analysed papers and evidence, asks the AI service for research
 * gaps, and stores gaps, their evidence links, questions and potential directions together with an
 * {@link AgentRun} trace. The AI call runs outside any DB transaction because it can take minutes.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class GapDiscoveryService {

    static final String WORKFLOW_TYPE = "GAP_DISCOVERY";
    /** Match the AI request schema's maximum papers per snapshot. */
    static final int MAX_PAPERS = 10;
    static final int DEFAULT_MAX_GAPS = 5;

    private final ProjectAccessService projectAccess;
    private final ProjectPaperRepository projectPaperRepository;
    private final PaperAnalysisRepository analysisRepository;
    private final EvidenceRepository evidenceRepository;
    private final ProblemProfileRepository profileRepository;
    private final ResearchGapRepository gapRepository;
    private final GapEvidenceRepository gapEvidenceRepository;
    private final ResearchQuestionRepository questionRepository;
    private final ResearchDirectionRepository directionRepository;
    private final AgentRunRepository runRepository;
    private final AgentStepLogRepository stepLogRepository;
    private final AiServiceClient aiClient;
    private final PaperMapper mapper;
    private final ObjectMapper objectMapper;
    private final WorkflowEngineService workflow;
    private final TransactionTemplate tx;
    private final EntityManager entityManager;

    private record Prepared(AiGapGeneration.Request request, UUID runId, Set<UUID> evidenceIds, String checkpoint) {
    }

    /** Generates gaps for the project and returns the ones just created (possibly none). */
    public List<GapDto> generate(UUID userId, UUID projectId, Integer maxGaps) {
        return generate(userId, projectId, maxGaps, null);
    }

    public List<GapDto> generate(UUID userId, UUID projectId, Integer maxGaps, Consumer<String> progress) {
        int limit = maxGaps == null ? DEFAULT_MAX_GAPS : maxGaps;
        Prepared prepared = tx.execute(status -> prepare(userId, projectId, limit));

        AiGapGeneration.Response response;
        try {
            response = progress == null ? aiClient.generateGaps(prepared.request()) : aiClient.generateGaps(prepared.request(), progress);
        } catch (RestClientResponseException ex) {
            throw failRun(prepared.runId(), toFailure(ex));
        } catch (RestClientException ex) {
            tx.executeWithoutResult(s -> markFailed(prepared.runId(), "GAP_AI_UNREACHABLE", ex.getMessage(), List.of()));
            throw new AiServiceException("The AI service could not generate research gaps: " + ex.getMessage(), ex);
        }
        if (response == null || response.gaps() == null) {
            tx.executeWithoutResult(s -> markFailed(prepared.runId(), "GAP_AI_EMPTY", "Empty response", List.of()));
            throw new AiServiceException("The AI service returned an empty result.", null);
        }
        if (progress != null) progress.accept("saving_gaps");
        return tx.execute(status -> save(projectId, prepared, response));
    }

    // ---- reads / user decisions ------------------------------------------------------------------

    public List<GapDto> list(UUID userId, UUID projectId) {
        return tx.execute(status -> {
            projectAccess.requireOwned(userId, projectId);
            return toDtos(gapRepository.findByProjectIdOrderByCreatedAtDesc(projectId));
        });
    }

    /** Records the user's verdict on a gap. Reviewing at least one gap unlocks the GAP_VERIFICATION stage. */
    public GapDto review(UUID userId, UUID projectId, UUID gapId, GapVerificationStatus verdict) {
        return tx.execute(status -> {
            projectAccess.requireOwned(userId, projectId);
            ResearchGap gap = gapRepository.findByIdAndProjectId(gapId, projectId)
                    .orElseThrow(() -> new ResourceNotFoundException("Gap not found: " + gapId));
            gap.setVerificationStatus(verdict);
            gap.setReviewedAt(Instant.now());
            gapRepository.save(gap);
            workflow.autoAdvanceIfEligible(projectId, JourneyStage.GAP_VERIFICATION);
            return toDtos(List.of(gap)).get(0);
        });
    }

    public List<DirectionDto> listDirections(UUID userId, UUID projectId) {
        return tx.execute(status -> {
            projectAccess.requireOwned(userId, projectId);
            return directionRepository.findByProjectIdOrderByCreatedAtDesc(projectId).stream().map(this::toDto).toList();
        });
    }

    /** Selecting a direction demotes a previously selected one, so a project has at most one chosen direction. */
    public DirectionDto selectDirection(UUID userId, UUID projectId, UUID directionId, DirectionStatus newStatus) {
        return tx.execute(status -> {
            projectAccess.requireOwned(userId, projectId);
            ResearchDirection direction = directionRepository.findByIdAndProjectId(directionId, projectId)
                    .orElseThrow(() -> new ResourceNotFoundException("Direction not found: " + directionId));
            if (newStatus == DirectionStatus.SELECTED) {
                for (ResearchDirection other : directionRepository.findByProjectIdAndSelectionStatus(projectId, DirectionStatus.SELECTED)) {
                    if (!other.getId().equals(directionId)) {
                        other.setSelectionStatus(DirectionStatus.ALTERNATIVE);
                        other.setSelectedAt(null);
                        directionRepository.save(other);
                    }
                }
                direction.setSelectedAt(Instant.now());
            } else {
                direction.setSelectedAt(null);
            }
            direction.setSelectionStatus(newStatus);
            directionRepository.save(direction);
            if (newStatus == DirectionStatus.SELECTED) {
                workflow.autoAdvanceIfEligible(projectId, JourneyStage.DIRECTION_SELECTION);
            }
            return toDto(direction);
        });
    }

    // ---- snapshot -------------------------------------------------------------------------------

    private Prepared prepare(UUID userId, UUID projectId, int maxGaps) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);

        List<ProjectPaper> candidates = projectPaperRepository.findAllByProject(projectId).stream()
                .filter(pp -> pp.getRelevanceStatus() != RelevanceStatus.REJECTED)
                .sorted(Comparator.comparing((ProjectPaper pp) -> pp.getRelevanceStatus() == RelevanceStatus.SELECTED ? 0 : 1))
                .toList();

        Map<ProjectPaper, PaperAnalysis> analysed = new LinkedHashMap<>();
        for (ProjectPaper pp : candidates) {
            analysisRepository.findFirstByProjectIdAndPaperIdOrderByVersionDesc(projectId, pp.getPaper().getId())
                    .filter(a -> a.getExtractionStatus() == ExtractionStatus.COMPLETED)
                    .filter(a -> a.getAnalysisScope() != AnalysisScope.METADATA)
                    .ifPresent(a -> analysed.put(pp, a));
        }
        Map<UUID, List<Evidence>> evidenceByAnalysis = analysed.isEmpty() ? Map.of()
                : evidenceRepository.findByPaperAnalysisIdIn(
                        analysed.values().stream().map(PaperAnalysis::getId).collect(Collectors.toSet()))
                        .stream().collect(Collectors.groupingBy(e -> e.getPaperAnalysis().getId()));

        List<AiGapGeneration.PaperInput> papers = new ArrayList<>();
        Set<UUID> evidenceIds = new HashSet<>();
        for (Map.Entry<ProjectPaper, PaperAnalysis> entry : analysed.entrySet()) {
            if (papers.size() == MAX_PAPERS) {
                break;
            }
            PaperAnalysis a = entry.getValue();
            List<Evidence> evidence = evidenceByAnalysis.getOrDefault(a.getId(), List.of());
            if (evidence.isEmpty()) {
                continue; // the engine needs at least one quote per paper
            }
            List<AiGapGeneration.SourceEvidence> sources = evidence.stream().map(this::toSource).toList();
            sources.forEach(s -> evidenceIds.add(s.evidenceId()));
            papers.add(new AiGapGeneration.PaperInput(a.getPaper().getId(), a.getPaper().getTitle(), a.getId(),
                    a.getVersion(), a.getAnalysisScope().name(),
                    new AiGapGeneration.RelatedWork(null, false, List.of()), fields(a), sources));
        }
        if (papers.isEmpty()) {
            throw new ApiException(ErrorCode.INVALID_REQUEST,
                    "No paper has been analysed with evidence yet. Analyse at least one paper in Compare papers before you Find gaps.");
        }

        ProblemProfile profile = profileRepository.findByProjectIdOrderByVersionDesc(projectId).stream().findFirst().orElse(null);
        AiGapGeneration.Context context = new AiGapGeneration.Context(project.getOriginalIdea(), project.getDomain(),
                profile == null ? null : profile.getId(), profile == null ? null : profile.getVersion(),
                profile == null ? null : profile.getProfileData(), profile == null,
                profile == null ? null : profile.getClarificationStatus().name());

        UUID checkpointRun = WorkflowCheckpoint.current();
        String checkpoint = checkpointRun == null ? null : UUID.nameUUIDFromBytes(
                (checkpointRun + ":" + mapper.toJson(new AiGapGeneration.Request(null, maxGaps, context, papers)))
                        .getBytes(StandardCharsets.UTF_8)).toString();
        Map<String, Object> input = new LinkedHashMap<>();
        input.put("maxGaps", maxGaps);
        input.put("paperIds", papers.stream().map(AiGapGeneration.PaperInput::paperId).toList());
        if (checkpoint != null) input.put("checkpoint", checkpoint);
        AgentRun run = runRepository.save(AgentRun.builder()
                .project(project)
                .workflowType(WORKFLOW_TYPE)
                .currentStep("generate")
                .status(AgentRunStatus.RUNNING)
                .iterationCount(1)
                .maxIterations(1)
                .startedAt(Instant.now())
                .inputReference(mapper.toJson(input))
                .build());
        return new Prepared(new AiGapGeneration.Request(run.getId(), maxGaps, context, papers),
                run.getId(), evidenceIds, checkpoint);
    }

    private Map<String, Object> fields(PaperAnalysis a) {
        Map<String, Object> f = new LinkedHashMap<>();
        f.put("research_problem", a.getResearchProblem());
        f.put("research_objective", a.getResearchObjective());
        f.put("target_context", a.getTargetContext());
        f.put("methodology", a.getMethodology());
        f.put("dataset_or_sample", a.getDatasetOrSample());
        f.put("evaluation_metrics", String.join(", ", mapper.readStringList(a.getEvaluationMetrics())));
        f.put("main_findings", a.getMainFindings());
        f.put("limitations", a.getLimitations());
        f.put("future_work", a.getFutureWork());
        return f;
    }

    private AiGapGeneration.SourceEvidence toSource(Evidence e) {
        JsonNode location = parseJson(e.getSourceLocation());
        String field = location != null && location.hasNonNull("field") ? location.get("field").asText() : "context";
        String where = location != null && location.hasNonNull("location") ? location.get("location").asText() : null;
        return new AiGapGeneration.SourceEvidence(e.getId(), field, e.getEvidenceText(), where,
                e.getEvidenceType() == null ? null : e.getEvidenceType().name(), e.getVerificationStatus().name());
    }

    // ---- persistence ----------------------------------------------------------------------------

    private List<GapDto> save(UUID projectId, Prepared prepared, AiGapGeneration.Response response) {
        AgentRun run = runRepository.findById(prepared.runId()).orElseThrow();
        ResearchProject project = run.getProject();
        if (prepared.checkpoint() != null) {
            entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
            var previous = runRepository.findCompletedGapCheckpoint(projectId, prepared.checkpoint());
            if (previous.isPresent()) {
                run.setStatus(AgentRunStatus.COMPLETED);
                run.setCurrentStep("recovered");
                run.setCompletedAt(Instant.now());
                run.setOutputReference(previous.get().getOutputReference());
                runRepository.save(run);
                var ids = new ArrayList<UUID>();
                parseJson(run.getOutputReference()).path("gapIds").forEach(id -> ids.add(UUID.fromString(id.asText())));
                return toDtos(gapRepository.findAllById(ids));
            }
        }
        List<ResearchGap> created = new ArrayList<>();

        for (AiGapGeneration.Gap g : response.gaps()) {
            ResearchGap gap = gapRepository.save(ResearchGap.builder()
                    .project(project)
                    .title(truncate(g.title(), 500))
                    .description(g.description())
                    .gapType(enumOr(GapType.class, g.gapType(), GapType.OTHER))
                    .claimOrigin(enumOr(GapOrigin.class, g.claimOrigin(), GapOrigin.POTENTIAL_GAP))
                    .verificationStatus(GapVerificationStatus.PROPOSED)
                    .reasoningSummary(g.reasoningSummary())
                    .knownLimitations(mapper.toJson(g.knownLimitations() == null ? List.of() : g.knownLimitations()))
                    .verificationBrief(g.verificationBrief() == null ? null : g.verificationBrief().toString())
                    .build());
            created.add(gap);

            Set<String> seen = new HashSet<>();
            Set<UUID> linkedEvidenceIds = new HashSet<>();
            List<AiGapGeneration.EvidenceLink> links = g.evidenceLinks() == null ? List.of() : g.evidenceLinks();
            for (AiGapGeneration.EvidenceLink link : links) {
                RelationType relation = enumOr(RelationType.class, link.relation(), RelationType.CONTEXTUAL);
                // Only quotes we sent can be cited; anything else is an invented source and is dropped.
                if (link.evidenceId() == null || !prepared.evidenceIds().contains(link.evidenceId())
                        || !seen.add(link.evidenceId() + ":" + relation)) {
                    continue;
                }
                linkedEvidenceIds.add(link.evidenceId());
                gapEvidenceRepository.save(GapEvidence.builder()
                        .gap(gap)
                        .evidence(evidenceRepository.getReferenceById(link.evidenceId()))
                        .relationshipType(relation)
                        .explanation(link.explanation())
                        .build());
            }

            List<ResearchQuestion> questions = new ArrayList<>();
            for (AiGapGeneration.Question q : g.questions() == null ? List.<AiGapGeneration.Question>of() : g.questions()) {
                questions.add(questionRepository.save(ResearchQuestion.builder()
                        .project(project).gap(gap).questionText(q.text()).rationale(q.rationale()).build()));
            }
            for (AiGapGeneration.Direction d : g.potentialDirections() == null ? List.<AiGapGeneration.Direction>of() : g.potentialDirections()) {
                ResearchQuestion question = d.questionIndex() != null && d.questionIndex() >= 0 && d.questionIndex() < questions.size()
                        ? questions.get(d.questionIndex()) : null;
                directionRepository.save(ResearchDirection.builder()
                        .project(project).gap(gap).researchQuestion(question)
                        .title(truncate(d.title(), 500))
                        .problemStatement(question == null ? null : question.getQuestionText())
                        .rationale(d.rationale())
                        .proposedMethod(d.proposedMethod())
                        .scoreMethod(directionCitations(d, linkedEvidenceIds))
                        .build());
            }
        }

        run.setStatus(AgentRunStatus.COMPLETED);
        run.setCurrentStep("completed");
        run.setCompletedAt(Instant.now());
        run.setStopReason(response.noGapReason());
        Map<String, Object> output = new LinkedHashMap<>();
        output.put("gapIds", created.stream().map(ResearchGap::getId).toList());
        output.put("model", response.model());
        output.put("promptVersion", response.promptVersion());
        output.put("graphVersion", response.graphVersion());
        output.put("warnings", response.warnings() == null ? List.of() : response.warnings());
        run.setOutputReference(mapper.toJson(output));
        runRepository.save(run);
        saveTrace(run, response.workflowTrace());

        if (!created.isEmpty()) {
            workflow.autoAdvanceIfEligible(projectId, JourneyStage.GAP_DISCOVERY);
        }
        log.info("Gap run {} for project {} produced {} gaps", run.getId(), projectId, created.size());
        return toDtos(created);
    }

    private String directionCitations(AiGapGeneration.Direction direction, Set<UUID> linkedEvidence) {
        if (direction.citationAnchors() == null || direction.citationAnchors().isEmpty()) return null;
        var anchors = direction.citationAnchors().stream()
                .filter(anchor -> anchor != null && anchor.evidenceIds() != null)
                .map(anchor -> new AiGapGeneration.CitationAnchor(anchor.text(),
                        anchor.evidenceIds().stream().filter(linkedEvidence::contains).toList()))
                .filter(anchor -> !anchor.evidenceIds().isEmpty())
                .toList();
        return anchors.isEmpty() ? null : mapper.toJson(Map.of("citationAnchors", anchors, "verificationProposal", false));
    }

    private void saveTrace(AgentRun run, List<AiGapGeneration.TraceEntry> trace) {
        if (trace == null) {
            return;
        }
        int order = 1;
        for (AiGapGeneration.TraceEntry t : trace) {
            stepLogRepository.save(AgentStepLog.builder()
                    .agentRun(run)
                    .stepName(truncate(t.node() + (t.attempt() > 1 ? "#" + t.attempt() : ""), 100))
                    .stepOrder(order++)
                    .status(enumOr(AgentStepStatus.class, t.status(), AgentStepStatus.COMPLETED))
                    .executionTimeMs(t.durationMs())
                    .startedAt(t.startedAt())
                    .completedAt(t.completedAt())
                    .errorMessage(t.errorCode())
                    .outputReference(t.output() == null ? null : t.output().toString())
                    .build());
        }
    }

    // ---- failures -------------------------------------------------------------------------------

    private AiGapGeneration.Failure toFailure(RestClientResponseException ex) {
        try {
            AiGapGeneration.Failure f = objectMapper.readValue(ex.getResponseBodyAsString(), AiGapGeneration.Failure.class);
            if (f.errorCode() != null) {
                return f;
            }
        } catch (Exception ignored) {
            // FastAPI validation errors and proxies do not use the failure envelope
        }
        return new AiGapGeneration.Failure("AI_SERVICE_ERROR", "HTTP " + ex.getStatusCode().value(), List.of());
    }

    private ApiException failRun(UUID runId, AiGapGeneration.Failure failure) {
        tx.executeWithoutResult(s -> markFailed(runId, failure.errorCode(), failure.message(), failure.workflowTrace()));
        HttpStatus status = switch (failure.errorCode()) {
            case "GAP_AI_TIMEOUT" -> HttpStatus.GATEWAY_TIMEOUT;
            case "GAP_ENGINE_NOT_READY", "GAP_ENGINE_BUSY", "GAP_PROVIDER_UNAVAILABLE" -> HttpStatus.SERVICE_UNAVAILABLE;
            case "GAP_INPUT_TOO_LARGE" -> HttpStatus.PAYLOAD_TOO_LARGE;
            default -> HttpStatus.BAD_GATEWAY;
        };
        if (Set.of("GAP_CITATION_REQUIRED", "DIRECTION_CITATION_REQUIRED").contains(failure.errorCode())) {
            return new ApiException(ErrorCode.INTERNAL_ERROR, failure.message(), status);
        }
        return new ApiException(ErrorCode.INTERNAL_ERROR,
                "Could not generate research gaps (" + failure.errorCode() + ")", status);
    }

    private void markFailed(UUID runId, String errorCode, String message, List<AiGapGeneration.TraceEntry> trace) {
        runRepository.findById(runId).ifPresent(run -> {
            run.setStatus(AgentRunStatus.FAILED);
            run.setCurrentStep("failed");
            run.setCompletedAt(Instant.now());
            run.setErrorSummary(truncate(errorCode + (message == null ? "" : ": " + message), 2000));
            runRepository.save(run);
            saveTrace(run, trace);
        });
    }

    // ---- mapping --------------------------------------------------------------------------------

    private List<GapDto> toDtos(List<ResearchGap> gaps) {
        if (gaps.isEmpty()) {
            return List.of();
        }
        Set<UUID> ids = gaps.stream().map(ResearchGap::getId).collect(Collectors.toSet());
        Map<UUID, List<GapEvidence>> links = group(gapEvidenceRepository.findByGapIdIn(ids), l -> l.getGap().getId());
        Map<UUID, List<ResearchQuestion>> questions = group(questionRepository.findByGapIdIn(ids), q -> q.getGap().getId());
        Map<UUID, List<ResearchDirection>> directions = group(directionRepository.findByGapIdIn(ids), d -> d.getGap().getId());
        return gaps.stream().map(g -> new GapDto(g.getId(), g.getTitle(), g.getDescription(), g.getGapType(),
                g.getClaimOrigin(), g.getVerificationStatus(), g.getReasoningSummary(),
                mapper.readStringListLenient(g.getKnownLimitations()), parseJson(g.getVerificationBrief()),
                links.getOrDefault(g.getId(), List.of()).stream()
                        .map(l -> new GapDto.EvidenceLinkDto(l.getEvidence().getId(), l.getRelationshipType(), l.getExplanation())).toList(),
                questions.getOrDefault(g.getId(), List.of()).stream()
                        .map(q -> new GapDto.QuestionDto(q.getId(), q.getQuestionText(), q.getRationale())).toList(),
                directions.getOrDefault(g.getId(), List.of()).stream()
                        .map(d -> new GapDto.DirectionDto(d.getId(), d.getTitle())).toList(),
                g.getReviewedAt(), g.getCreatedAt())).toList();
    }

    private DirectionDto toDto(ResearchDirection d) {
        return new DirectionDto(d.getId(), d.getGap() == null ? null : d.getGap().getId(),
                d.getResearchQuestion() == null ? null : d.getResearchQuestion().getId(), d.getTitle(),
                d.getProblemStatement(), d.getRationale(), d.getProposedMethod(), d.getSelectionStatus(),
                d.getSelectedAt(), d.getCreatedAt(), DirectionReportDto.of(d));
    }

    private static <T> Map<UUID, List<T>> group(Collection<T> items, Function<T, UUID> key) {
        return items.stream().collect(Collectors.groupingBy(key));
    }

    /** Tolerates JSON stored as an object or as a JSON string literal holding an object. */
    private JsonNode parseJson(String raw) {
        if (raw == null || raw.isBlank()) {
            return null;
        }
        try {
            JsonNode node = objectMapper.readTree(raw);
            if (node != null && node.isTextual()) {
                node = objectMapper.readTree(node.asText());
            }
            return node;
        } catch (Exception ex) {
            return null;
        }
    }

    private static <E extends Enum<E>> E enumOr(Class<E> type, String value, E fallback) {
        if (value == null) {
            return fallback;
        }
        try {
            return Enum.valueOf(type, value);
        } catch (IllegalArgumentException ex) {
            return fallback;
        }
    }

    private static String truncate(String s, int max) {
        return s == null || s.length() <= max ? s : s.substring(0, max);
    }
}
