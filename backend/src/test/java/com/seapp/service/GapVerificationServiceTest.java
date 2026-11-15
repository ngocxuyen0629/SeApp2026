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
import com.seapp.client.AiServiceClient;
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
    private AiServiceClient aiClient;

    @org.mockito.Spy
    private PaperMapper paperMapper = new PaperMapper(new tools.jackson.databind.ObjectMapper());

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
                                "LLM automates screening", "We automate screening.", 0.9),
                        new AiGapVerification.FoundPaper("openalex", "W2", "Manual study", 2003, "Venue",
                                null, null, "CONTEXTUAL", "manual context", null, 0.4)),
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
        when(questionRepository.save(any())).thenAnswer(i -> i.getArgument(0));
        when(directionRepository.save(any())).thenAnswer(i -> {
            savedDirections.add(i.getArgument(0));
            return i.getArgument(0);
        });
        when(agentRunRepository.save(any())).thenAnswer(i -> i.getArgument(0));
        lenient().when(gapRepository.save(any())).thenAnswer(i -> i.getArgument(0));
        lenient().when(directionRepository.findByGapId(gapId)).thenReturn(savedDirections);
    }

    @Test
    @DisplayName("verify: cập nhật gap, lưu evidence + GapEvidence, tạo direction/question, ghi AgentRun COMPLETED")
    void verifyPersistsReport() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        savesReturnTheirArgument();
        when(aiClient.verifyGap(any())).thenReturn(cannedResponse());

        var report = service.verify(userId, projectId, gapId);

        assertThat(report.status()).isEqualTo("CONTRADICTED");
        assertThat(report.gapTitle()).isEqualTo("No LLM screening");
        assertThat(report.papers()).hasSize(2);
        assertThat(report.papers().get(0).evidenceId()).isNotNull();
        assertThat(report.directions()).hasSize(1);
        assertThat(report.directions().get(0).researchQuestion()).isEqualTo("Can LLMs match humans?");
        assertThat(report.directions().get(0).novelty()).isEqualTo(4);

        ArgumentCaptor<Evidence> evidence = ArgumentCaptor.forClass(Evidence.class);
        verify(evidenceRepository, times(2)).save(evidence.capture());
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
        verify(aiClient, never()).verifyGap(any());
    }

    @Test
    @DisplayName("verify: lỗi AI service → AgentRun FAILED + AiServiceException")
    void verifyMarksFailedRun() {
        when(gapRepository.findById(gapId)).thenReturn(Optional.of(gap));
        when(agentRunRepository.save(any())).thenAnswer(i -> i.getArgument(0));
        when(aiClient.verifyGap(any())).thenThrow(new RestClientException("boom"));

        assertThatThrownBy(() -> service.verify(userId, projectId, gapId))
                .isInstanceOf(AiServiceException.class);

        ArgumentCaptor<AgentRun> run = ArgumentCaptor.forClass(AgentRun.class);
        verify(agentRunRepository, times(2)).save(run.capture());
        assertThat(run.getValue().getStatus()).isEqualTo(AgentRunStatus.FAILED);
        assertThat(run.getValue().getErrorSummary()).contains("boom");
    }
}
