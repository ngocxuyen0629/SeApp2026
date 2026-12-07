package com.seapp.service;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.transaction.TransactionStatus;
import org.springframework.web.client.RestClientException;
import com.seapp.client.ClarificationClient;
import com.seapp.dto.gap.GapReference;
import com.seapp.dto.paper.ResearchMatrixDto;
import com.seapp.entity.ResearchGap;
import com.seapp.entity.ResearchProject;
import com.seapp.entity.WorkspaceChatTurn;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.WorkspaceChatTurnRepository;
import tools.jackson.databind.ObjectMapper;

class WorkspaceChatServiceTest {
    @Test void usesSavedGapOrderAndOnlyAcceptsAnActiveGapFromThisProject() {
        var access = mock(ProjectAccessService.class);
        var papers = mock(ProjectPaperRepository.class);
        var gaps = mock(ResearchGapRepository.class);
        var turns = mock(WorkspaceChatTurnRepository.class);
        var paperService = mock(PaperService.class);
        var client = mock(ClarificationClient.class);
        var tx = mock(TransactionTemplate.class);
        when(tx.execute(any())).thenAnswer(i -> ((org.springframework.transaction.support.TransactionCallback<?>) i.getArgument(0))
                .doInTransaction(mock(TransactionStatus.class)));
        var service = new WorkspaceChatService(access, papers, gaps, turns, paperService, client, new ObjectMapper(), tx);
        var user = UUID.randomUUID();
        var project = UUID.randomUUID();
        var report = UUID.randomUUID();
        var first = UUID.randomUUID();
        var second = UUID.randomUUID();
        when(access.requireOwned(user, project)).thenReturn(ResearchProject.builder().originalIdea("Stored idea").build());
        when(paperService.matrix(user, project, null)).thenReturn(new ResearchMatrixDto(List.of(), List.of()));
        when(gaps.findByProjectIdOrderByCreatedAtDesc(project)).thenReturn(List.of(
                ResearchGap.builder().id(second).title("Second").build(), ResearchGap.builder().id(first).title("First").build()));
        when(turns.findByIdAndProjectId(report, project)).thenReturn(java.util.Optional.of(WorkspaceChatTurn.builder().section("gaps")
                .gapReferences(List.of(new GapReference(first, "First"), new GapReference(second, "Second"))).build()));

        service.plan(user, project, "Kiểm chứng gap thứ hai", UUID.randomUUID(), report);

        verify(client).plan(eq(project), argThat(body -> !body.has("active_gap_id")
                && first.toString().equals(body.path("gap_report").get(0).asText())
                && second.toString().equals(body.path("gap_report").get(1).asText())));
    }

    @Test void includesSelectedAndRejectedFlagsForRecommendationSeeds() {
        var access=mock(ProjectAccessService.class);
        var papers=mock(ProjectPaperRepository.class);
        var paperService=mock(PaperService.class);
        var client=mock(ClarificationClient.class);
        var tx=mock(TransactionTemplate.class);
        when(tx.execute(any())).thenAnswer(i -> ((org.springframework.transaction.support.TransactionCallback<?>)i.getArgument(0)).doInTransaction(mock(TransactionStatus.class)));
        var service=new WorkspaceChatService(access,papers,mock(com.seapp.repository.ResearchGapRepository.class),mock(com.seapp.repository.WorkspaceChatTurnRepository.class),paperService,client,new ObjectMapper(),tx);
        var user=UUID.randomUUID(); var project=UUID.randomUUID(); var id=UUID.randomUUID();
        when(access.requireOwned(user,project)).thenReturn(ResearchProject.builder().originalIdea("Stored idea").build());
        var paper=com.seapp.entity.Paper.builder().id(id).build();
        when(papers.findAllByProject(project)).thenReturn(List.of(com.seapp.entity.ProjectPaper.builder().paper(paper)
                .relevanceStatus(com.seapp.enums.RelevanceStatus.REJECTED).build()));
        var dto=mock(com.seapp.dto.paper.PaperDto.class);
        when(dto.id()).thenReturn(id); when(dto.title()).thenReturn("Rejected seed");
        when(paperService.matrix(user,project,null)).thenReturn(new ResearchMatrixDto(List.of(),List.of(new ResearchMatrixDto.Row(dto,false,null,java.util.Map.of(),null))));
        service.plan(user,project,"Recommend papers avoiding rejected ones",null,null);
        verify(client).plan(eq(project),argThat(body->body.path("papers").get(0).path("excluded").asBoolean()
                && !body.path("papers").get(0).path("selected").asBoolean()));
    }

    @Test void checksOwnershipBeforeSendingAnyContextToTheModel() {
        var access=mock(ProjectAccessService.class);
        var papers=mock(ProjectPaperRepository.class);
        var paperService=mock(PaperService.class);
        var client=mock(ClarificationClient.class);
        var tx=mock(TransactionTemplate.class);
        when(tx.execute(any())).thenAnswer(i -> ((org.springframework.transaction.support.TransactionCallback<?>)i.getArgument(0)).doInTransaction(mock(TransactionStatus.class)));
        var service=new WorkspaceChatService(access,papers,mock(com.seapp.repository.ResearchGapRepository.class),mock(com.seapp.repository.WorkspaceChatTurnRepository.class),paperService,client,new ObjectMapper(),tx);
        var user=UUID.randomUUID(); var project=UUID.randomUUID();
        when(access.requireOwned(user,project)).thenThrow(new ResourceNotFoundException("missing"));
        assertThatThrownBy(()->service.plan(user,project,"compare",null,null)).isInstanceOf(ResourceNotFoundException.class);
        verifyNoInteractions(client,papers,paperService);
    }

    @Test void sendsServerOwnedContextAndDoesNotLeakProviderErrors() {
        var access=mock(ProjectAccessService.class);
        var papers=mock(ProjectPaperRepository.class);
        var paperService=mock(PaperService.class);
        var client=mock(ClarificationClient.class);
        var tx=mock(TransactionTemplate.class);
        when(tx.execute(any())).thenAnswer(i -> ((org.springframework.transaction.support.TransactionCallback<?>)i.getArgument(0)).doInTransaction(mock(TransactionStatus.class)));
        var service=new WorkspaceChatService(access,papers,mock(com.seapp.repository.ResearchGapRepository.class),mock(com.seapp.repository.WorkspaceChatTurnRepository.class),paperService,client,new ObjectMapper(),tx);
        var user=UUID.randomUUID(); var project=UUID.randomUUID();
        when(access.requireOwned(user,project)).thenReturn(ResearchProject.builder().originalIdea("Stored idea").build());
        when(papers.findAllByProject(project)).thenReturn(List.of());
        when(paperService.matrix(user,project,null)).thenReturn(new ResearchMatrixDto(List.of(),List.of()));
        when(client.plan(eq(project),any())).thenThrow(new RestClientException("private provider response"));
        assertThatThrownBy(()->service.plan(user,project,"compare",null,null)).isInstanceOf(AiServiceException.class)
            .hasMessageNotContaining("private");
        verify(client).plan(eq(project),argThat(body->body.path("original_idea").asText().equals("Stored idea")));
    }
}
