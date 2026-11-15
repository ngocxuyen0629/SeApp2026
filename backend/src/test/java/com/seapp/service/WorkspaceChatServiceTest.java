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
