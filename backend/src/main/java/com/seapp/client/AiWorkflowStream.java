package com.seapp.client;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.function.Consumer;

import org.springframework.http.MediaType;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

import tools.jackson.databind.json.JsonMapper;

/** Reads the internal AI service's single-line SSE events until the terminal response. */
final class AiWorkflowStream {
    private static final JsonMapper JSON = new JsonMapper();

    private AiWorkflowStream() { }

    static <T> T post(RestClient client, String path, Object request, Class<T> result, Consumer<String> progress) {
        return post(client, path, request, result, progress, null);
    }

    static <T> T post(RestClient client, String path, Object request, Class<T> result, Consumer<String> progress, String serviceKey) {
        var call = client.post().uri(path).contentType(MediaType.APPLICATION_JSON);
        var runId = WorkflowCheckpoint.current();
        if (runId != null) {
            call.header("X-Workflow-Run", runId.toString());
            if (serviceKey != null && !serviceKey.isBlank()) call.header("X-Service-Key", serviceKey);
        }
        return call
                .accept(MediaType.TEXT_EVENT_STREAM).body(request).exchange((outbound, response) -> {
                    if (response.getStatusCode().isError()) {
                        throw new RestClientResponseException("AI workflow request failed", response.getStatusCode(),
                                response.getStatusText(), response.getHeaders(), response.getBody().readAllBytes(),
                                StandardCharsets.UTF_8);
                    }
                    try (var reader = new BufferedReader(new InputStreamReader(response.getBody(), StandardCharsets.UTF_8))) {
                        String line;
                        while ((line = reader.readLine()) != null) {
                            if (!line.startsWith("data: ")) continue;
                            var event = JSON.readTree(line.substring(6));
                            var data = event.path("data");
                            switch (event.path("type").asText()) {
                                case "progress" -> progress.accept(event.path("phase").asText());
                                case "result" -> { return JSON.treeToValue(data, result); }
                                case "error" -> throw new RestClientResponseException("AI workflow failed",
                                        event.path("status").asInt(502), "AI workflow failed", null,
                                        JSON.writeValueAsBytes(data), StandardCharsets.UTF_8);
                                default -> { }
                            }
                        }
                    }
                    throw new RestClientException("AI workflow stream closed before reporting an outcome");
                });
    }
}
