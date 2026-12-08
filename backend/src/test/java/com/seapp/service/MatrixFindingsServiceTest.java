package com.seapp.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.IntStream;

import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

import com.seapp.client.AiServiceClient;
import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.MatrixFindings;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.dto.paper.PaperDetailDto;
import com.seapp.dto.paper.PaperDto;
import com.seapp.enums.AnalysisScope;
import com.seapp.enums.EvidenceVerificationStatus;
import com.seapp.enums.RelevanceStatus;

class MatrixFindingsServiceTest {
    @Test
    void leavesRoomForAllFivePapersUnderTheSourceLimit() {
        UUID user = UUID.randomUUID();
        UUID project = UUID.randomUUID();
        var papers = mock(PaperService.class);
        var ai = mock(AiServiceClient.class);
        when(papers.list(user, project)).thenReturn(IntStream.rangeClosed(1, 5)
                .mapToObj(index -> paper("Paper " + index)).toList());
        when(ai.writeMatrixFindings(any())).thenAnswer(invocation -> {
            MatrixFindings.Request request = invocation.getArgument(0);
            assertThat(request.sources()).hasSize(60);
            assertThat(request.sources().stream().map(MatrixFindings.Source::title).distinct())
                    .containsExactly("Paper 1", "Paper 2", "Paper 3", "Paper 4", "Paper 5");
            return new MatrixFindings.Response("A comparison [E1].");
        });

        var result = new MatrixFindingsService(papers, ai, mock(JdbcTemplate.class)).generate(user, project, false);

        assertThat(result.evidenceReferences()).hasSize(60);
    }

    private PaperDetailDto paper(String title) {
        UUID id = UUID.randomUUID();
        var metadata = new PaperDto(id, title, null, null, null, null, null, null, null, null, null, List.of());
        var evidence = IntStream.rangeClosed(1, 25)
                .mapToObj(index -> new EvidenceDto(UUID.randomUUID(), "main_findings", "Excerpt " + index,
                        "PDF p. 1", null, null, EvidenceVerificationStatus.UNVERIFIED, null,
                        id, title, null, null, null, null, null))
                .toList();
        var analysis = new PaperAnalysisDto(UUID.randomUUID(), 1, null, null, AnalysisScope.FULL_TEXT, null, null,
                Map.of("main_findings", new AnalysisFieldDto("Cited results", true, evidence)));
        return new PaperDetailDto(metadata, RelevanceStatus.SELECTED, null, null, analysis);
    }
}
