package com.seapp.client;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.UUID;
import java.util.List;
import com.seapp.dto.PaperMetadata;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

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

    public JsonNode getList(UUID projectId, UUID sessionId, String what, Integer afterSequence) {
        String uri = sessions(projectId) + "/" + sessionId + "/" + what
                + (afterSequence == null ? "" : "?afterSequence=" + afterSequence);
        return restClient.get().uri(uri).retrieve().body(JsonNode.class);
    }
}
