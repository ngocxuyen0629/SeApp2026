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
import com.seapp.dto.paper.ResearchMatrixDto;
import com.seapp.entity.ResearchProject;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperRepository;
import tools.jackson.databind.ObjectMapper;

class WorkspaceChatServiceTest {
    @Test void includesSelectedAndRejectedFlagsForRecommendationSeeds() {
        var access=mock(ProjectAccessService.class);
        var papers=mock(ProjectPaperRepository.class);
        var paperService=mock(PaperService.class);
        var client=mock(ClarificationClient.class);
        var tx=mock(TransactionTemplate.class);
        when(tx.execute(any())).thenAnswer(i -> ((org.springframework.transaction.support.TransactionCallback<?>)i.getArgument(0)).doInTransaction(mock(TransactionStatus.class)));
        var service=new WorkspaceChatService(access,papers,paperService,client,new ObjectMapper(),tx);
        var user=UUID.randomUUID(); var project=UUID.randomUUID(); var id=UUID.randomUUID();
        when(access.requireOwned(user,project)).thenReturn(ResearchProject.builder().originalIdea("Stored idea").build());
        var paper=com.seapp.entity.Paper.builder().id(id).build();
        when(papers.findAllByProject(project)).thenReturn(List.of(com.seapp.entity.ProjectPaper.builder().paper(paper)
                .relevanceStatus(com.seapp.enums.RelevanceStatus.REJECTED).build()));
        var dto=mock(com.seapp.dto.paper.PaperDto.class);
        when(dto.id()).thenReturn(id); when(dto.title()).thenReturn("Rejected seed");
        when(paperService.matrix(user,project,null)).thenReturn(new ResearchMatrixDto(List.of(),List.of(new ResearchMatrixDto.Row(dto,false,null,java.util.Map.of()))));
        service.plan(user,project,"Recommend papers avoiding rejected ones");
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
        var service=new WorkspaceChatService(access,papers,paperService,client,new ObjectMapper(),tx);
        var user=UUID.randomUUID(); var project=UUID.randomUUID();
        when(access.requireOwned(user,project)).thenThrow(new ResourceNotFoundException("missing"));
        assertThatThrownBy(()->service.plan(user,project,"compare")).isInstanceOf(ResourceNotFoundException.class);
        verifyNoInteractions(client,papers,paperService);
    }

    @Test void sendsServerOwnedContextAndDoesNotLeakProviderErrors() {
        var access=mock(ProjectAccessService.class);
        var papers=mock(ProjectPaperRepository.class);
        var paperService=mock(PaperService.class);
        var client=mock(ClarificationClient.class);
        var tx=mock(TransactionTemplate.class);
        when(tx.execute(any())).thenAnswer(i -> ((org.springframework.transaction.support.TransactionCallback<?>)i.getArgument(0)).doInTransaction(mock(TransactionStatus.class)));
        var service=new WorkspaceChatService(access,papers,paperService,client,new ObjectMapper(),tx);
        var user=UUID.randomUUID(); var project=UUID.randomUUID();
        when(access.requireOwned(user,project)).thenReturn(ResearchProject.builder().originalIdea("Stored idea").build());
        when(papers.findAllByProject(project)).thenReturn(List.of());
        when(paperService.matrix(user,project,null)).thenReturn(new ResearchMatrixDto(List.of(),List.of()));
        when(client.plan(eq(project),any())).thenThrow(new RestClientException("private provider response"));
        assertThatThrownBy(()->service.plan(user,project,"compare")).isInstanceOf(AiServiceException.class)
            .hasMessageNotContaining("private");
        verify(client).plan(eq(project),argThat(body->body.path("original_idea").asText().equals("Stored idea")));
    }
}
