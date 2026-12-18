package com.seapp.client;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class AiScholarClientTest {
    @Test
    void manualQuerySurvivesUrlEncoding() throws Exception {
        String query = "C++ retrieval, a;b & tiếng Việt {study}";
        var received = new AtomicReference<String>();
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/v1/papers/search", exchange -> {
            String value = Arrays.stream(exchange.getRequestURI().getRawQuery().split("&"))
                    .filter(param -> param.startsWith("q="))
                    .findFirst().orElseThrow().substring(2);
            received.set(URLDecoder.decode(value, StandardCharsets.UTF_8));
            byte[] payload = "{\"papers\":[],\"attempts\":[],\"failed\":false}".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, payload.length);
            try (var out = exchange.getResponseBody()) {
                out.write(payload);
            }
        });
        server.start();
        try {
            var client = new AiScholarClient("http://127.0.0.1:" + server.getAddress().getPort(), 5, "");
            assertThat(client.search("openalex", query, 5, 1).failed()).isFalse();
            assertThat(received.get()).isEqualTo(query);
        } finally {
            server.stop(0);
        }
    }
}
