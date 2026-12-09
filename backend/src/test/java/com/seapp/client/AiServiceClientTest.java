package com.seapp.client;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;

import org.junit.jupiter.api.Test;

import com.seapp.ai.AiGapVerification;
import com.sun.net.httpserver.HttpServer;

class AiServiceClientTest {

    @Test
    void verifyGapSendsTheFastApiRequestShape() throws IOException {
        AtomicReference<String> body = new AtomicReference<>();
        HttpServer server = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        server.createContext("/api/v1/verification/gaps/verify", exchange -> {
            body.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            byte[] response = "{\"verdict\":\"NEEDS_REVIEW\",\"reasoningSummary\":\"test\"}"
                    .getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, response.length);
            exchange.getResponseBody().write(response);
            exchange.close();
        });
        server.start();
        try {
            AiServiceClient client = new AiServiceClient(
                    "http://localhost:" + server.getAddress().getPort(), 10, 10, 10);
            client.verifyGap(new AiGapVerification.Request(
                    new AiGapVerification.GapInput("Gap", "Description", "OTHER"),
                    List.of(), "profile", 3, 8, false,
                    List.of(new AiGapVerification.ExistingDirection("Pilot", "Does it work?", "Classroom observation"))));

            assertThat(body.get()).contains("\"gap\":{\"title\":\"Gap\"")
                    .contains("\"gapEvidence\":[]").contains("\"maxQueries\":3")
                    .contains("\"existingDirections\":[{\"title\":\"Pilot\",\"researchQuestion\":\"Does it work?\"");
        } finally {
            server.stop(0);
        }
    }
}
