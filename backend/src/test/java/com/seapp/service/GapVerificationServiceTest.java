package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Optional;
import java.util.UUID;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.web.client.RestClientException;

import com.seapp.ai.AiGapVerification;
import com.seapp.client.GapVerificationClient;
import com.seapp.entity.AgentRun;
import com.seapp.entity.DirectionEvidence;
import com.seapp.entity.Evidence;
import com.seapp.entity.GapEvidence;
import com.seapp.entity.ResearchDirection;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.enums.AgentRunStatus;
import com.seapp.enums.EvidenceOrigin;
import com.seapp.enums.EvidenceType;
import com.seapp.enums.GapType;
import com.seapp.enums.GapVerificationStatus;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ResourceNotFoundException;

@ExtendWith(MockitoExtension.class)
class GapVerificationServiceTest {

    @Mock
    private ProjectAccessService access;

    @Mock
    private com.seapp.repository.ResearchGapRepository gapRepository;

    @Mock
    private com.seapp.repository.GapEvidenceRepository gapEvidenceRepository;

    @Mock
    private com.seapp.repository.EvidenceRepository evidenceRepository;

    @Mock
    private com.seapp.repository.ResearchDirectionRepository directionRepository;

    @Mock
    private com.seapp.repository.ResearchQuestionRepository questionRepository;

    @Mock
    private com.seapp.repository.DirectionEvidenceRepository directionEvidenceRepository;

    @Mock
    private com.seapp.repository.AgentRunRepository agentRunRepository;

    @Mock
    private GapVerificationClient aiClient;
    @Mock private com.seapp.repository.GapVerificationSnapshotRepository snapshots;
    @Mock private org.springframework.transaction.support.TransactionTemplate transactions;
    @Mock private jakarta.persistence.EntityManager entityManager;
    @Mock private WorkflowEngineService workflow;
    private final java.util.Map<UUID, com.seapp.entity.GapVerificationSnapshot> storedSnapshots = new java.util.LinkedHashMap<>();
    private final java.util.Map<UUID, AgentRun> runs = new java.util.HashMap<>();

    @InjectMocks
    private GapVerificationService service;

    private final UUID userId = UUID.randomUUID();
    private final UUID projectId = UUID.randomUUID();
    private final UUID gapId = UUID.randomUUID();
    private final List<GapEvidence> linkedEvidence = new java.util.ArrayList<>();
    private final List<ResearchDirection> savedDirections = new java.util.ArrayList<>();
    private ResearchProject project;
    private ResearchGap gap;

    @BeforeEach
    void setUp() {
        lenient().when(transactions.execute(any())).thenAnswer(i ->
                ((org.springframework.transaction.support.TransactionCallback<?>) i.getArgument(0)).doInTransaction(null));
        lenient().doAnswer(i -> {
            ((java.util.function.Consumer<org.springframework.transaction.TransactionStatus>) i.getArgument(0)).accept(null);
            return null;
        }).when(transactions).executeWithoutResult(any());
        lenient().when(snapshots.save(any())).thenAnswer(i -> {
            com.seapp.entity.GapVerificationSnapshot snapshot = i.getArgument(0);
            storedSnapshots.put(snapshot.getId(), snapshot); return snapshot;
        });
        lenient().when(snapshots.findById(any())).thenAnswer(i -> Optional.ofNullable(storedSnapshots.get(i.getArgument(0))));
        lenient().when(snapshots.findFirstByGapIdAndStatusOrderByStartedAtDesc(any(), any())).thenAnswer(i ->
                storedSnapshots.values().stream().filter(v -> "COMPLETED".equals(v.getStatus()))
                    .max(java.util.Comparator.comparing(com.seapp.entity.GapVerificationSnapshot::getStartedAt)));
        lenient().when(agentRunRepository.findById(any())).thenAnswer(i -> Optional.ofNullable(runs.get(i.getArgument(0))));
        lenient().when(agentRunRepository.save(any())).thenAnswer(i -> {
            AgentRun run = i.getArgument(0);
            if (run.getId() == null) run.setId(UUID.randomUUID()); runs.put(run.getId(), run); return run;
        });
        project = ResearchProject.builder().id(projectId).originalIdea("LLM literature screening").build();
        gap = ResearchGap.builder().id(gapId).project(project)
                .title("No LLM screening")
                .description("studies lack automation")
                .gapType(GapType.METHODOLOGICAL)
                .verificationStatus(GapVerificationStatus.PROPOSED)
                .build();
        Evidence limitation = Evidence.builder().id(UUID.randomUUID()).project(project)
                .evidenceText("authors acknowledge manual screening dominates")
                .originType(EvidenceOrigin.PAPER).build();
        linkedEvidence.add(GapEvidence.builder().gap(gap).evidence(limitation).build());
        lenient().when(access.requireOwned(userId, projectId)).thenReturn(project);
        lenient().when(gapEvidenceRepository.findByGapId(gapId)).thenReturn(linkedEvidence);
    }

    private static AiGapVerification.Response cannedResponse() {
        return new AiGapVerification.Response(
                List.of(new AiGapVerification.QueryItem("llm screening automation", "challenge gap")),
                List.of(
                        new AiGapVerification.FoundPaper("openalex", "W1", "LLM screening", 2024, "Venue",
                                "10.1/x", "https://openalex.org/W1", "CONTRADICTING",
                                  "LLM automates screening", "We automate screening.", 0.9, 4, null, null),
                        new AiGapVerification.FoundPaper("openalex", "W2", "Manual study", 2003, "Venue",
                                  null, null, "CONTEXTUAL", "manual context", null, 0.4, null, null, null)),
                "CONTRADICTED", "automation exists", List.of("abstract-only evidence"),
                false,
                new AiGapVerification.Assessment(4, "novel"), new AiGapVerification.Assessment(3, ""),
                new AiGapVerification.Assessment(5, "high impact"),
                List.of(new AiGapVerification.Direction("Benchmark LLM screening", "Can LLMs match humans?",
                        "assert", "method", List.of("data"), "contribution", List.of("risk"),
                        new AiGapVerification.Assessment(4, "n"), new AiGapVerification.Assessment(3, "f"),
                        new AiGapVerification.Assessment(5, "i"))),
                1, "COMPLETED");
    }

    private void savesReturnTheirArgument() {
        when(evidenceRepository.save(any())).thenAnswer(i -> {
            Evidence e = i.getArgument(0);
            if (e.getId() == null) e.setId(UUID.randomUUID()); // JPA @UuidGenerator fills this in production
            return e;
        });
        when(gapEvidenceRepository.save(any())).thenAnswer(i -> {
            linkedEvidence.add(i.getArgument(0));
            return i.getArgument(0);
        });
        savesDirections();
    }

    @Test
    void resolvesOnlyCitableSourcesAndReloadsTheirIdsFromTheSnapshot() {
        var original = linkedEvidence.getFirst().getEvidence();
        original.setPaper(com.seapp.entity.Paper.builder().title("Original compared paper").build());
        var response = cannedResponse();
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesReturnTheirArgument();
        when(aiClient.verifyGap(any(), any())).thenReturn(new AiGapVerification.Response(
                response.queries(), response.papers(), response.verdict(), response.reasoningSummary(),
                response.knownLimitations(), response.insufficientEvidence(), response.novelty(),
                response.feasibility(), response.impact(), response.directions(), response.iterations(), response.stopReason(),
                List.of(new AiGapVerification.CitationAnchor("automation exists", List.of("P1", "P2", "E99", "P1")),
                        new AiGapVerification.CitationAnchor("abstract-only evidence", List.of("E1")),
                        new AiGapVerification.CitationAnchor("not in either section", List.of("P1")))));

        var report = service.verify(userId, projectId, gapId);
        assertThat(report.citationAnchors()).hasSize(2);
        assertThat(report.citationAnchors().getFirst().evidenceIds()).containsExactly(report.papers().getFirst().evidenceId());
        assertThat(report.citationAnchors().getLast().evidenceIds()).containsExactly(original.getId());
        assertThat(snapshots.findById(report.snapshotId()).orElseThrow().getReportJson()).doesNotContain("citationAnchors");
        assertThat(service.getReport(userId, projectId, gapId).citationAnchors()).isEqualTo(report.citationAnchors());
    }

    private void savesDirections() {
        when(questionRepository.save(any())).thenAnswer(i -> i.getArgument(0));
        when(directionRepository.save(any())).thenAnswer(i -> {
            ResearchDirection d = i.getArgument(0);
            if (d.getId() == null) d.setId(UUID.randomUUID());
            savedDirections.add(d);
            return i.getArgument(0);
        });
        lenient().when(gapRepository.save(any())).thenAnswer(i -> i.getArgument(0));
        lenient().when(directionRepository.findByGapId(gapId)).thenReturn(savedDirections);
    }

    @Test
    @DisplayName("verify: cập nhật gap, lưu evidence + GapEvidence, tạo direction/question, ghi AgentRun COMPLETED")
    void verifyPersistsReport() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesReturnTheirArgument();
        when(aiClient.verifyGap(any(), any())).thenReturn(cannedResponse());

        var report = service.verify(userId, projectId, gapId);

        assertThat(report.status()).isEqualTo("CONTRADICTED");
        assertThat(report.gapTitle()).isEqualTo("No LLM screening");
        assertThat(report.gapType()).isEqualTo("METHODOLOGICAL");
        assertThat(report.papers()).hasSize(2);
        assertThat(report.papers().get(0).evidenceId()).isNotNull();
        assertThat(report.papers().get(0).pdfPage()).isEqualTo(4);
        assertThat(report.directions()).hasSize(1);
        assertThat(report.directions().get(0).researchQuestion()).isEqualTo("Can LLMs match humans?");
        assertThat(report.directions().get(0).novelty()).isEqualTo(4);

        ArgumentCaptor<Evidence> evidence = ArgumentCaptor.forClass(Evidence.class);
        verify(evidenceRepository, times(2)).save(evidence.capture());
        assertThat(evidence.getAllValues().getFirst().getSourceLocation()).contains("\"pdfPage\":4", "PDF p. 4");
        assertThat(evidence.getAllValues())
                .extracting(Evidence::getEvidenceType)
                .containsExactly(EvidenceType.CONTRADICTING_EVIDENCE, EvidenceType.CONTEXTUAL_EVIDENCE);
        assertThat(evidence.getAllValues()).allSatisfy(e -> {
            assertThat(e.getOriginType()).isEqualTo(EvidenceOrigin.AI_INFERENCE);
            assertThat(e.getProject().getId()).isEqualTo(projectId);
        });

        ArgumentCaptor<ResearchGap> gapCaptor = ArgumentCaptor.forClass(ResearchGap.class);
        verify(gapRepository).save(gapCaptor.capture());
        assertThat(gapCaptor.getValue().getVerificationStatus()).isEqualTo(GapVerificationStatus.CONTRADICTED);
        assertThat(gapCaptor.getValue().getNoveltyAssessment()).contains("4");
        assertThat(gapCaptor.getValue().getReviewedAt()).isNotNull();

        verify(directionRepository).save(any(ResearchDirection.class));
        verify(questionRepository).save(any());
        verify(directionEvidenceRepository, times(1)).save(any(DirectionEvidence.class));
        verify(agentRunRepository, times(2)).save(any(AgentRun.class));
    }

    @Test
    @DisplayName("verify: gap thuộc project khác bị chặn (không lộ dữ liệu)")
    void verifyRejectsForeignGap() {
        ResearchGap other = ResearchGap.builder().id(gapId)
                .project(ResearchProject.builder().id(UUID.randomUUID()).build())
                .title("other")
                .gapType(GapType.OTHER)
                .verificationStatus(GapVerificationStatus.PROPOSED)
                .build();
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(other));

        assertThatThrownBy(() -> service.verify(userId, projectId, gapId))
                .isInstanceOf(ResourceNotFoundException.class);
        verify(aiClient, never()).verifyGap(any(), any());
    }

    @Test
    @DisplayName("verify: lỗi AI service → AgentRun FAILED + AiServiceException")
    void verifyMarksFailedRun() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        when(aiClient.verifyGap(any(), any())).thenThrow(new RestClientException("boom"));

        assertThatThrownBy(() -> service.verify(userId, projectId, gapId))
                .isInstanceOf(AiServiceException.class);

        ArgumentCaptor<AgentRun> run = ArgumentCaptor.forClass(AgentRun.class);
        verify(agentRunRepository, times(2)).save(run.capture());
        assertThat(run.getValue().getStatus()).isEqualTo(AgentRunStatus.FAILED);
        assertThat(run.getValue().getErrorSummary()).contains("retry").doesNotContain("boom");
    }

    @Test
    void reportRequiresProjectOwner() {
        when(access.requireOwned(userId, projectId)).thenThrow(new ResourceNotFoundException("not owned"));
        lenient().when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        assertThatThrownBy(() -> service.getReport(userId, projectId, gapId))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    void selectingDirectionUnselectsPrevious() {
        var old = com.seapp.entity.ResearchDirection.builder().id(UUID.randomUUID()).project(project)
                .selectionStatus(com.seapp.enums.DirectionStatus.SELECTED).build();
        var next = com.seapp.entity.ResearchDirection.builder().id(UUID.randomUUID()).project(project)
                .selectionStatus(com.seapp.enums.DirectionStatus.PROPOSED).build();
        when(directionRepository.findById(next.getId())).thenReturn(Optional.of(next));
        lenient().when(directionRepository.findByProjectIdAndSelectionStatus(projectId,
                com.seapp.enums.DirectionStatus.SELECTED)).thenReturn(List.of(old));
        service.selectDirection(userId, projectId, next.getId(), true);
        assertThat(old.getSelectionStatus()).isEqualTo(com.seapp.enums.DirectionStatus.PROPOSED);
        assertThat(next.getSelectionStatus()).isEqualTo(com.seapp.enums.DirectionStatus.SELECTED);
    }

    @Test
    void rerunPreservesDirectionsAndDoesNotReuseVerificationEvidence() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesReturnTheirArgument();
        var first = cannedResponse();
        var repeated = new AiGapVerification.Direction("BENCHMARK: LLM screening", "Can LLMs match humans?!",
                "same proposal", "Method.", List.of(), "", List.of(), null, null, null);
        when(aiClient.verifyGap(any(), any())).thenReturn(first, new AiGapVerification.Response(
                first.queries(), first.papers(), first.verdict(), first.reasoningSummary(), first.knownLimitations(),
                first.insufficientEvidence(), first.novelty(), first.feasibility(), first.impact(),
                List.of(repeated), 1, "COMPLETED"));
        service.verify(userId, projectId, gapId);
        var second = service.verify(userId, projectId, gapId);
        verify(directionRepository, never()).deleteAll(any());
        ArgumentCaptor<AiGapVerification.Request> requests = ArgumentCaptor.forClass(AiGapVerification.Request.class);
        verify(aiClient, times(2)).verifyGap(requests.capture(), any());
        assertThat(requests.getAllValues().get(1).gapEvidence()).hasSize(1);
        assertThat(requests.getAllValues().getFirst().existingDirections()).isEmpty();
        assertThat(requests.getValue().existingDirections()).containsExactly(
                new AiGapVerification.ExistingDirection("Benchmark LLM screening", "Can LLMs match humans?", "method"));
        assertThat(second.papers()).hasSize(2);
        assertThat(second.directions()).isEmpty();
        verify(questionRepository, times(1)).save(any());
        assertThat(savedDirections).hasSize(1);
    }

    @Test
    void emptyFirstProposalLeavesAnUnscoredDraftButEmptyRerunCreatesNothing() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesDirections();
        var c = cannedResponse();
        when(aiClient.verifyGap(any(), any())).thenReturn(new AiGapVerification.Response(c.queries(), List.of(),
                "NEEDS_REVIEW", "Insufficient evidence", List.of(), true, null, null, null, List.of(), 1, "COMPLETED"));

        var first = service.verify(userId, projectId, gapId);
        assertThat(first.directions()).singleElement().satisfies(d -> {
            assertThat(d.unverifiedDraft()).isTrue();
            assertThat(d.novelty()).isNull();
        });
        assertThat(service.verify(userId, projectId, gapId).directions()).isEmpty();
        assertThat(savedDirections).hasSize(1);
    }

    @Test
    void confirmedCounterexamplePersistsTheGapWithoutCreatingADirection() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        when(evidenceRepository.save(any())).thenAnswer(invocation -> {
            Evidence evidence = invocation.getArgument(0);
            evidence.setId(UUID.randomUUID());
            return evidence;
        });
        var original = cannedResponse();
        when(aiClient.verifyGap(any(), any())).thenReturn(new AiGapVerification.Response(
                original.queries(), List.of(original.papers().getFirst()), "CONTRADICTED",
                "The paper reports the claimed missing work.", List.of(), false, null, null, null, List.of(),
                1, "COUNTEREXAMPLE_CONFIRMED",
                List.of(new AiGapVerification.CitationAnchor("The paper reports the claimed missing work.", List.of("P1")))));

        var report = service.verify(userId, projectId, gapId);

        assertThat(report.status()).isEqualTo("CONTRADICTED");
        assertThat(report.citationAnchors()).hasSize(1);
        assertThat(report.directions()).isEmpty();
        verify(gapRepository).save(gap);
        verify(questionRepository, never()).save(any());
        verify(directionRepository, never()).save(any());
    }

    @Test
    void noResultsPersistsUnverifiedDraftAndSuppressesNoveltyOnReload() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesDirections();
        var c = cannedResponse();
        when(aiClient.verifyGap(any(), any(UUID.class))).thenAnswer(invocation -> {
            AiGapVerification.Request request = invocation.getArgument(0);
            return new AiGapVerification.Response(c.queries(), List.of(), "NEEDS_REVIEW", "No papers",
                    List.of(), true, null, null, null, request.hasDirectionDrafts() ? List.of() : c.directions(),
                    1, "NO_SEARCH_RESULTS");
        });

        var report = service.verify(userId, projectId, gapId);
        var direction = service.getReport(userId, projectId, gapId).directions().getFirst();
        assertThat(report.status()).isEqualTo("NEEDS_REVIEW");
        assertThat(direction.unverifiedDraft()).isTrue();
        assertThat(direction.novelty()).isNull();
        assertThat(direction.feasibility()).isEqualTo(3);
        assertThat(service.verify(userId, projectId, gapId).directions()).containsExactly(direction);
        verify(directionRepository, times(1)).save(any());
    }

    @Test
    void noResultsReusesExistingGapDiscoveryDraft() {
        gap.setVerificationBrief("""
                {"verificationQuestions":[{"id":"q1","question":"Was delayed retention tested?"}]}
                """);
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        var draft = ResearchDirection.builder().id(UUID.randomUUID()).title("Original draft").build();
        when(directionRepository.findByGapId(gapId)).thenReturn(List.of(draft));
        var c = cannedResponse();
        when(aiClient.verifyGap(any(), any(UUID.class))).thenReturn(new AiGapVerification.Response(c.queries(), List.of(),
                "NEEDS_REVIEW", "No papers", List.of(), true, null, null, null,
                List.of(), 1, "NO_SEARCH_RESULTS"));

        var report = service.verify(userId, projectId, gapId);
        var request = ArgumentCaptor.forClass(AiGapVerification.Request.class);
        verify(aiClient).verifyGap(request.capture(), any(UUID.class));
        assertThat(request.getValue().hasDirectionDrafts()).isTrue();
        assertThat(request.getValue().discoveryQuestions()).containsExactly("Was delayed retention tested?");
        assertThat(report.directions()).singleElement().satisfies(d -> {
            assertThat(d.id()).isEqualTo(draft.getId());
            assertThat(d.verificationProposal()).isFalse();
        });
        verify(directionRepository, never()).save(any());
    }

    @Test
    void duplicateTitlesHaveDistinctEvidenceIdsAndInsufficientSurvivesReload() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesReturnTheirArgument();
        var c = cannedResponse();
        var p = c.papers().get(0);
        var duplicate = new AiGapVerification.FoundPaper(p.provider(), "different-id", p.title(), p.year(),
                 p.venue(), "different-doi", p.url(), p.stance(), p.claim(), p.quote(), p.confidence(), null, null, null);
        when(aiClient.verifyGap(any(), any())).thenReturn(new AiGapVerification.Response(c.queries(), List.of(p, duplicate),
                "NEEDS_REVIEW", c.reasoningSummary(), c.knownLimitations(), true, null, null, null,
                c.directions(), 1, "COMPLETED"));
        var report = service.verify(userId, projectId, gapId);
        assertThat(report.papers().get(0).evidenceId()).isNotEqualTo(report.papers().get(1).evidenceId());
        var reloaded = service.getReport(userId, projectId, gapId);
        assertThat(reloaded.insufficientEvidence()).isTrue();
        assertThat(report.snapshotId()).isNotNull();
        assertThat(reloaded.snapshotId()).isEqualTo(report.snapshotId());
        assertThat(reloaded.gapType()).isEqualTo("METHODOLOGICAL");
        assertThat(reloaded.novelty()).isNull();
        assertThat(reloaded.papers()).isEqualTo(report.papers());
    }

    @Test
    void unknownScoreValueKeepsRationaleAcrossReportReload() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesReturnTheirArgument();
        var c = cannedResponse();
        var unknown = new AiGapVerification.Assessment(null, "Not enough evidence to assess novelty");
        var d = c.directions().getFirst();
        var direction = new AiGapVerification.Direction(d.title(), d.researchQuestion(), d.rationale(), d.method(),
                d.resources(), d.contribution(), d.uncertainties(), unknown, d.feasibility(), d.impact(),
                List.of(new AiGapVerification.CitationAnchor(d.rationale(), List.of("P1", "P999"))));
        when(aiClient.verifyGap(any(), any())).thenReturn(new AiGapVerification.Response(c.queries(), c.papers(),
                "NEEDS_REVIEW", c.reasoningSummary(), c.knownLimitations(), true, unknown, c.feasibility(), c.impact(),
                List.of(direction), 1, "COMPLETED"));
        var report = service.verify(userId, projectId, gapId);
        assertThat(report.novelty()).isNotNull();
        assertThat(report.novelty().value()).isNull();
        assertThat(report.novelty().rationale()).isEqualTo(unknown.rationale());
        assertThat(report.directions().getFirst().novelty()).isNull();
        assertThat(savedDirections.getFirst().getTotalScore()).isNull();
        var reloaded = service.getReport(userId, projectId, gapId);
        assertThat(reloaded.novelty()).isEqualTo(report.novelty());
        assertThat(reloaded.directions().getFirst().citationAnchors()).singleElement().satisfies(anchor -> {
            assertThat(anchor.text()).isEqualTo(d.rationale());
            assertThat(anchor.evidenceIds()).containsExactly(report.papers().getFirst().evidenceId());
        });
    }

    @Test
    void rerunReloadPreservesSnapshotOrderWithPreviouslySelectedDirection() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesReturnTheirArgument();
        when(aiClient.verifyGap(any(), any())).thenReturn(cannedResponse());
        service.verify(userId, projectId, gapId);
        var old = savedDirections.getFirst();
        old.setSelectionStatus(com.seapp.enums.DirectionStatus.SELECTED);
        var rerun = service.verify(userId, projectId, gapId);
        // This tests report order, independent of wall-clock ties in the mock repository.
        when(snapshots.findFirstByGapIdAndStatusOrderByStartedAtDesc(gapId, "COMPLETED"))
                .thenReturn(Optional.of(new java.util.ArrayList<>(storedSnapshots.values()).getLast()));
        // Repository order differs from the snapshot's new-first, selected-old-last order.
        when(directionRepository.findByGapId(gapId)).thenReturn(List.of(old, savedDirections.getLast()));
        assertThat(service.getReport(userId, projectId, gapId).directions()).isEqualTo(rerun.directions());
    }
}
