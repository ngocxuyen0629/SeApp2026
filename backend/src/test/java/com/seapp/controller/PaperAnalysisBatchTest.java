package com.seapp.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import java.util.stream.IntStream;

import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletResponse;

import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.exception.AiServiceException;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.PaperAnalysisService;

import tools.jackson.databind.json.JsonMapper;

class PaperAnalysisBatchTest {
    @Test
    void runsTenAnalysesConcurrentlyAndStreamsIdentifiedResultsAndErrors() throws Exception {
        var service = mock(PaperAnalysisService.class);
        var controller = new PaperController(null, service, null, null, null);
        var user = mock(CustomUserDetails.class);
        var userId = UUID.randomUUID();
        var projectId = UUID.randomUUID();
        when(user.getId()).thenReturn(userId);
        List<UUID> ids = IntStream.range(0, 10).mapToObj(i -> UUID.randomUUID()).toList();
        var allStarted = new CountDownLatch(ids.size());
        when(service.analyze(eq(userId), eq(projectId), any(UUID.class), eq(false), any())).thenAnswer(call -> {
            UUID id = call.getArgument(2);
            Consumer<String> progress = call.getArgument(4);
            progress.accept("resolve_source");
            allStarted.countDown();
            if (!allStarted.await(10, TimeUnit.SECONDS)) {
                throw new IllegalStateException("Analysis requests did not start concurrently");
            }
            if (id.equals(ids.getFirst())) throw new AiServiceException("Gateway failed", null);
            return new PaperAnalysisDto(id, 1, null, null, null, null, Instant.now(), Map.of());
        });

        var response = new MockHttpServletResponse();
        controller.analyzeBatchStream(user, projectId, new PaperController.AnalyzeBatchRequest(ids), response);

        assertThat(response.getContentType()).startsWith("text/event-stream");
        var json = new JsonMapper();
        var events = response.getContentAsString().lines().filter(line -> line.startsWith("data: "))
                .map(line -> json.readTree(line.substring(6))).toList();
        assertThat(events.stream().filter(event -> event.path("type").asText().equals("progress"))
                .map(event -> event.path("paperId").asText()).toList())
                .containsExactlyInAnyOrderElementsOf(ids.stream().map(UUID::toString).toList());
        assertThat(events.stream().filter(event -> event.path("type").asText().equals("result") && event.has("paperId"))
                .map(event -> event.path("paperId").asText()).toList())
                .containsExactlyInAnyOrderElementsOf(ids.subList(1, 10).stream().map(UUID::toString).toList());
        assertThat(events.stream().filter(event -> event.path("type").asText().equals("error")).toList())
                .singleElement().satisfies(error -> {
                    assertThat(error.path("paperId").asText()).isEqualTo(ids.getFirst().toString());
                    assertThat(error.path("status").asInt()).isEqualTo(502);
                });
        assertThat(events.getLast().path("type").asText()).isEqualTo("result");
        assertThat(events.getLast().has("paperId")).isFalse();
    }
}
