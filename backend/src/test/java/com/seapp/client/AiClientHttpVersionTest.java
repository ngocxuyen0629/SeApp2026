package com.seapp.client;

import static org.assertj.core.api.Assertions.assertThat;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.seapp.ai.AiPaperAnalysis;
import com.sun.net.httpserver.Headers;
import com.sun.net.httpserver.HttpServer;
import tools.jackson.databind.ObjectMapper;

/**
 * uvicorn (h11) rejects the HTTP/2 cleartext upgrade the JDK client attempts by default, which made every
 * call to the AI service fail with 422/"invalid HTTP request". The clients must speak plain HTTP/1.1.
 */
class AiClientHttpVersionTest {

    private HttpServer server;
    private final AtomicReference<Headers> seen = new AtomicReference<>();

    @BeforeEach
    void start() throws Exception {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            seen.set(exchange.getRequestHeaders());
            exchange.getRequestBody().readAllBytes();
            byte[] body = "{\"fields\":{},\"confidence\":0.5,\"scope\":\"ABSTRACT\"}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        server.start();
    }

    @AfterEach
    void stop() {
        server.stop(0);
    }

    private String url() {
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    private void assertPlainHttp1() {
        Headers h = seen.get();
        assertThat(h).isNotNull();
        assertThat(h.containsKey("Upgrade")).as("no h2c upgrade").isFalse();
        assertThat(h.containsKey("Http2-settings")).isFalse();
    }

    @Test
    @DisplayName("AiServiceClient không gửi header Upgrade: h2c")
    void aiServiceClientUsesHttp1() {
        AiServiceClient client = new AiServiceClient(url(), 5, 5, 5);
        AiPaperAnalysis.Response r = client.analyzePaper(new AiPaperAnalysis.Request(UUID.randomUUID(), "t", null,
                java.util.List.of(), 2024, null, null, null, null, true, "ABSTRACT", null, false));
        assertThat(r.scope()).isEqualTo("ABSTRACT");
        assertPlainHttp1();
    }

    @Test
    @DisplayName("Gap endpoint dùng client riêng nhưng cũng chỉ HTTP/1.1")
    void gapClientUsesHttp1() {
        server.removeContext("/");
        server.createContext("/", exchange -> {
            seen.set(exchange.getRequestHeaders());
            exchange.getRequestBody().readAllBytes();
            byte[] body = "{\"gaps\":[],\"warnings\":[]}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        AiServiceClient client = new AiServiceClient(url(), 5, 5, 5);
        var r = client.generateGaps(new com.seapp.ai.AiGapGeneration.Request(UUID.randomUUID(), 1, null, java.util.List.of()));
        assertThat(r.gaps()).isEmpty();
        assertPlainHttp1();
    }

    @Test
    @DisplayName("ClarificationClient gửi X-Service-Key và không dùng h2c")
    void clarificationClientUsesHttp1AndKey() {
        ClarificationClient client = new ClarificationClient(url(), 5, "secret-key");
        client.getSession(UUID.randomUUID(), UUID.randomUUID());
        assertPlainHttp1();
        assertThat(seen.get().getFirst("X-Service-Key")).isEqualTo("secret-key");
    }

    @Test
    void clarificationStreamRelaysDraftsAndReturnsTheSavedView() {
        server.removeContext("/");
        server.createContext("/", exchange -> {
            seen.set(exchange.getRequestHeaders());
            exchange.getRequestBody().readAllBytes();
            exchange.getResponseHeaders().add("Content-Type", "application/x-ndjson");
            exchange.sendResponseHeaders(200, 0);
            try (var out = exchange.getResponseBody()) {
                out.write("{\"type\":\"text\",\"delta\":\"Câu hỏi nháp\"}\n".getBytes(StandardCharsets.UTF_8));
                out.flush();
                out.write("{\"type\":\"done\",\"view\":{\"displayText\":\"Câu hỏi đã lưu\"}}\n".getBytes(StandardCharsets.UTF_8));
            }
        });
        var json = new ObjectMapper();
        var drafts = new ArrayList<String>();
        var done = new ClarificationClient(url(), 5, "secret-key").streamTurn(UUID.randomUUID(), "turns",
                json.createObjectNode(), json, event -> drafts.add(event.path("delta").asText()));
        assertThat(drafts).containsExactly("Câu hỏi nháp");
        assertThat(done.path("view").path("displayText").asText()).isEqualTo("Câu hỏi đã lưu");
        assertThat(seen.get().getFirst("X-Service-Key")).isEqualTo("secret-key");
    }

    @Test
    void workflowMilestoneArrivesBeforeAiSendsResult() {
        var milestone = new CountDownLatch(1);
        server.createContext("/api/v1/gaps/generate/stream", exchange -> {
            exchange.getRequestBody().readAllBytes();
            exchange.getResponseHeaders().add("Content-Type", "text/event-stream");
            exchange.sendResponseHeaders(200, 0);
            try (var out = exchange.getResponseBody()) {
                out.write("data: {\"type\":\"progress\",\"phase\":\"compare_candidates\"}\n\n".getBytes(StandardCharsets.UTF_8));
                out.flush();
                try {
                    if (!milestone.await(3, TimeUnit.SECONDS)) return;
                } catch (InterruptedException ex) {
                    Thread.currentThread().interrupt();
                    return;
                }
                out.write("data: {\"type\":\"result\",\"data\":{\"gaps\":[]}}\n\n".getBytes(StandardCharsets.UTF_8));
            }
        });
        var client = new AiServiceClient(url(), 5, 5, 5);
        var result = client.generateGaps(new com.seapp.ai.AiGapGeneration.Request(UUID.randomUUID(), 1, null, java.util.List.of()),
                phase -> {
                    assertThat(phase).isEqualTo("compare_candidates");
                    milestone.countDown();
                });
        assertThat(result.gaps()).isEmpty();
    }

    @Test
    @DisplayName("Không cấu hình khóa thì không gửi header X-Service-Key")
    void noKeyNoHeader() {
        new ClarificationClient(url(), 5, "").getSession(UUID.randomUUID(), UUID.randomUUID());
        assertThat(seen.get().containsKey("X-Service-Key")).isFalse();
    }
}
