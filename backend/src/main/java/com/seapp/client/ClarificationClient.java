package com.seapp.client;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.UUID;
import java.util.List;
import java.util.function.Consumer;
import com.seapp.dto.PaperMetadata;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.client.RestClientException;

import tools.jackson.databind.ObjectMapper;

import tools.jackson.databind.JsonNode;

/**
 * Thin client for clarification and workspace tools. The internal service key stays on the server:
 * the frontend only ever talks to the backend, which checks project ownership before every call.
 */
@Component
public class ClarificationClient {

    private final RestClient restClient;

    public ClarificationClient(@Value("${seapp.ai.base-url}") String baseUrl,
            @Value("${seapp.ai.timeout-seconds}") long timeoutSeconds,
            @Value("${seapp.ai.service-key:}") String serviceKey) {
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(
                HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1) // uvicorn does not speak h2c upgrade
                        .connectTimeout(Duration.ofSeconds(5)).build());
        factory.setReadTimeout(Duration.ofSeconds(timeoutSeconds));
        RestClient.Builder builder = RestClient.builder().baseUrl(baseUrl).requestFactory(factory);
        if (serviceKey != null && !serviceKey.isBlank()) {
            builder.defaultHeader("X-Service-Key", serviceKey);
        }
        this.restClient = builder.build();
    }

    private static String sessions(UUID projectId) {
        return "/api/v1/clarification/projects/" + projectId + "/sessions";
    }

    public JsonNode createSession(UUID projectId, JsonNode body) {
        return restClient.post().uri(sessions(projectId)).contentType(MediaType.APPLICATION_JSON).body(body)
                .retrieve().body(JsonNode.class);
    }

    public JsonNode plan(UUID projectId, JsonNode body) {
        return restClient.post().uri(sessions(projectId) + "/plan").contentType(MediaType.APPLICATION_JSON)
                .body(body).retrieve().body(JsonNode.class);
    }

    public JsonNode report(UUID projectId, JsonNode body) {
        return restClient.post().uri(sessions(projectId) + "/report").contentType(MediaType.APPLICATION_JSON)
                .body(body).retrieve().body(JsonNode.class);
    }

    public JsonNode compareCodeMode(JsonNode body) {
        return restClient.post().uri("/api/v1/papers/compare/code-mode").contentType(MediaType.APPLICATION_JSON)
                .body(body).retrieve().body(JsonNode.class);
    }

    public String streamPaperSummary(UUID projectId, JsonNode body, ObjectMapper json, Consumer<String> onText) {
        return streamNarrative(projectId, "/paper-summary/stream", body, json, onText);
    }

    public String streamResearchReport(UUID projectId, JsonNode body, ObjectMapper json, Consumer<String> onText) {
        return streamNarrative(projectId, "/report/stream", body, json, onText);
    }

    private String streamNarrative(UUID projectId, String path, JsonNode body, ObjectMapper json, Consumer<String> onText) {
        return restClient.post().uri(sessions(projectId) + path)
                .contentType(MediaType.APPLICATION_JSON).body(body).exchange((request, response) -> {
                    if (!response.getStatusCode().is2xxSuccessful()) {
                        throw new RestClientException("Report narrative unavailable");
                    }
                    try (var reader = new BufferedReader(new InputStreamReader(response.getBody(), StandardCharsets.UTF_8))) {
                        StringBuilder summary = new StringBuilder();
                        for (String line; (line = reader.readLine()) != null;) {
                            var event = json.readTree(line);
                            if ("done".equals(event.path("type").asText()) && !summary.toString().isBlank()) {
                                return summary.toString().strip();
                            }
                            if (!"text".equals(event.path("type").asText()) || !event.path("delta").isString()) break;
                            String delta = event.path("delta").asText();
                            if (summary.length() + delta.length() > 12000) break;
                            summary.append(delta);
                            onText.accept(delta);
                        }
                    }
                    throw new RestClientException("Report narrative ended early");
                });
    }

    public List<PaperMetadata> sources(UUID projectId, JsonNode body) {
        var result = restClient.post().uri(sessions(projectId) + "/sources").contentType(MediaType.APPLICATION_JSON)
                .body(body).retrieve().body(PaperMetadata[].class);
        return result == null ? List.of() : List.of(result);
    }

    public JsonNode getSession(UUID projectId, UUID sessionId) {
        return restClient.get().uri(sessions(projectId) + "/" + sessionId).retrieve().body(JsonNode.class);
    }

    public JsonNode post(UUID projectId, UUID sessionId, String action, JsonNode body) {
        return restClient.post().uri(sessions(projectId) + "/" + sessionId + "/" + action)
                .contentType(MediaType.APPLICATION_JSON).body(body).retrieve().body(JsonNode.class);
    }

    public JsonNode streamTurn(UUID projectId, String action, JsonNode body, ObjectMapper json, Consumer<JsonNode> emit) {
        return restClient.post().uri(sessions(projectId) + "/" + projectId + "/" + action + "/stream")
                .contentType(MediaType.APPLICATION_JSON).body(body).exchange((request, response) -> {
                    if (!response.getStatusCode().is2xxSuccessful()) {
                        throw new RestClientException("Clarification stream unavailable");
                    }
                    try (var reader = new BufferedReader(new InputStreamReader(response.getBody(), StandardCharsets.UTF_8))) {
                        for (String line; (line = reader.readLine()) != null;) {
                            var event = json.readTree(line);
                            switch (event.path("type").asText()) {
                                case "status", "text", "reset" -> emit.accept(event);
                                case "done", "error" -> { return event; }
                                default -> throw new RestClientException("Invalid clarification event");
                            }
                        }
                    }
                    throw new RestClientException("Clarification stream ended early");
                });
    }

    public JsonNode getList(UUID projectId, UUID sessionId, String what, Integer afterSequence) {
        String uri = sessions(projectId) + "/" + sessionId + "/" + what
                + (afterSequence == null ? "" : "?afterSequence=" + afterSequence);
        return restClient.get().uri(uri).retrieve().body(JsonNode.class);
    }
}
