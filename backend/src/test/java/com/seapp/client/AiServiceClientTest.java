package com.seapp.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.web.client.RestClientException;

import com.seapp.ai.AiPaperAnalysis;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

/**
 * Test cho AiServiceClient: kiem tra contract POST /api/v1/papers/analyze.
 */
class AiServiceClientTest {

    private HttpServer server;
    private String baseUrl;
    private final List<String> requestedPaths = new CopyOnWriteArrayList<>();
    private final List<String> requestBodies = new CopyOnWriteArrayList<>();
    private int status = 200;
    private String body = "{}";

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/v1/papers/analyze", exchange -> {
            requestedPaths.add(exchange.getRequestURI().getPath());
            requestBodies.add(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] payload = body.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(status, payload.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(payload);
            }
        });
        server.start();
        baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    private AiPaperAnalysis.Request givenRequest() {
        return new AiPaperAnalysis.Request(UUID.randomUUID(), "Paper", "Tóm tắt", List.of("A"), 2024, "ICML",
                "10.1000/x", null, "https://example.org", true, "ABSTRACT");
    }

    @Test
    @DisplayName("analyzePaper: goi dung endpoint POST va doc duoc fields/evidence")
    void analyzePaper_parsesResponse() {
        body = """
                {
                  "confidence": 0.82,
                  "scope": "FULL_TEXT",
                  "fields": {
                    "research_problem": {
                      "value": "Vấn đề nghiên cứu",
                      "items": [],
                      "confidence": 0.9,
                      "evidence": [{"text": "Trích dẫn", "location": "abstract"}]
                    }
                  }
                }""";
        AiServiceClient client = new AiServiceClient(baseUrl, 10);

        AiPaperAnalysis.Response response = client.analyzePaper(givenRequest());

        assertThat(requestedPaths).contains("/api/v1/papers/analyze");
        assertThat(requestBodies.get(0)).contains("\"scope\":\"ABSTRACT\"").contains("\"allowFullText\":true");
        assertThat(response.confidence()).isEqualTo(0.82d);
        assertThat(response.scope()).isEqualTo("FULL_TEXT");
        assertThat(response.fields()).containsKey("research_problem");
        assertThat(response.fields().get("research_problem").value()).isEqualTo("Vấn đề nghiên cứu");
        assertThat(response.fields().get("research_problem").evidence()).hasSize(1);
        assertThat(response.fields().get("research_problem").evidence().get(0).text()).isEqualTo("Trích dẫn");
    }

    @Test
    @DisplayName("analyzePaper: AI service tra ve them truong la bi bo qua")
    void analyzePaper_ignoresUnknownFields() {
        body = """
                {"confidence":0.5,"scope":"METADATA","fields":{},"extra_field":{"x":1}}""";
        AiServiceClient client = new AiServiceClient(baseUrl, 10);

        AiPaperAnalysis.Response response = client.analyzePaper(givenRequest());

        assertThat(response.fields()).isEmpty();
        assertThat(response.scope()).isEqualTo("METADATA");
    }

    @Test
    @DisplayName("analyzePaper: AI service loi thi nem RestClientException")
    void analyzePaper_propagatesServerError() {
        status = 502;
        body = "{\"detail\":\"AI down\"}";
        AiServiceClient client = new AiServiceClient(baseUrl, 10);

        assertThatThrownBy(() -> client.analyzePaper(givenRequest()))
                .isInstanceOf(RestClientException.class);
    }
}
