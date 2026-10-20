package com.seapp.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.CopyOnWriteArrayList;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import com.seapp.dto.PaperMetadata;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;

/**
 * Test cho AiScholarClient: dung HTTP server that tren may de kiem tra
 * duong dan, query param va hieu nha JSON.
 */
class AiScholarClientTest {

    private HttpServer server;
    private String baseUrl;
    private final List<String> requestedPaths = new CopyOnWriteArrayList<>();
    private final List<String> requestedQueries = new CopyOnWriteArrayList<>();
    private int status = 200;
    private String body = "[]";

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/v1/papers/search", exchange -> {
            requestedPaths.add(exchange.getRequestURI().getPath());
            requestedQueries.add(exchange.getRequestURI().getQuery());
            respond(exchange);
        });
        server.createContext("/api/v1/papers", exchange -> {
            requestedPaths.add(exchange.getRequestURI().getPath());
            respond(exchange);
        });
        server.start();
        baseUrl = "http://127.0.0.1:" + server.getAddress().getPort();
    }

    private void respond(HttpExchange exchange) throws IOException {
        byte[] payload = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, payload.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(payload);
        }
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    @Test
    @DisplayName("search: goi dung path, truyen query va do duoi dang PaperMetadata")
    void search_callsCorrectEndpoint() {
        body = """
                [{
                  "sourceProvider":"openalex","externalId":"W1","title":"Paper một",
                  "authors":["A"],"publicationYear":2023,"venue":"ICML","doi":"10.1000/1",
                  "sourceUrl":"https://example.org/1","abstractText":"Tóm tắt","citationCount":7,
                  "metadataJson":"{\\"cited_by_count\\":7}"
                }]""";
        AiScholarClient client = new AiScholarClient(baseUrl, 10);

        List<PaperMetadata> results = client.search("openalex", "transformer", 25, 2);

        assertThat(results).hasSize(1);
        assertThat(results.get(0).title()).isEqualTo("Paper một");
        assertThat(results.get(0).citationCount()).isEqualTo(7);
        assertThat(results.get(0).authors()).containsExactly("A");

        assertThat(requestedPaths).contains("/api/v1/papers/search");
        assertThat(requestedQueries.get(0)).contains("q=transformer").contains("provider=openalex")
                .contains("per_page=25").contains("page=2");
    }

    @Test
    @DisplayName("search: ten provider 'semantic-scholar' duoc chuan hoa thanh 'semanticscholar'")
    void search_normalisesProvider() {
        AiScholarClient client = new AiScholarClient(baseUrl, 10);

        client.search("semantic-scholar", "graph", 10, 1);

        assertThat(requestedQueries.get(0)).contains("provider=semanticscholar");
    }

    @Test
    @DisplayName("search: per_page <= 0 thi mac dinh 100")
    void search_usesDefaultPerPage() {
        AiScholarClient client = new AiScholarClient(baseUrl, 10);

        client.search("openalex", "x", 0, 0);

        assertThat(requestedQueries.get(0)).contains("per_page=100").contains("page=1");
    }

    @Test
    @DisplayName("getWork: goi dung path voi provider va external id")
    void getWork_callsCorrectEndpoint() {
        body = """
                {"sourceProvider":"openalex","externalId":"W9","title":"Bài báo","authors":[],
                 "publicationYear":2020,"venue":null,"doi":null,"sourceUrl":null,
                 "abstractText":null,"citationCount":null,"metadataJson":null}""";
        AiScholarClient client = new AiScholarClient(baseUrl, 10);

        PaperMetadata paper = client.getWork("openalex", "W9");

        assertThat(paper.title()).isEqualTo("Bài báo");
        assertThat(requestedPaths).contains("/api/v1/papers/openalex/W9");
    }

    @Test
    @DisplayName("AI service tra loi loi thi nem exception")
    void search_propagatesServerError() {
        status = 500;
        body = "{\"detail\":\"boom\"}";
        AiScholarClient client = new AiScholarClient(baseUrl, 10);

        assertThatThrownBy(() -> client.search("openalex", "x", 10, 1))
                .isInstanceOf(org.springframework.web.client.RestClientResponseException.class);
    }
}
