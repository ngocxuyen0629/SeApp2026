package com.seapp.client;

import java.net.http.HttpClient;
import java.time.Duration;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import com.seapp.ai.AiGapVerification;
import com.seapp.ai.AiPaperAnalysis;

@Component
public class AiServiceClient {

    private final RestClient restClient;

    public AiServiceClient(@Value("${seapp.ai.base-url}") String baseUrl,
            @Value("${seapp.ai.timeout-seconds}") long timeoutSeconds) {
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(
                HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build());
        factory.setReadTimeout(Duration.ofSeconds(timeoutSeconds));
        this.restClient = RestClient.builder().baseUrl(baseUrl).requestFactory(factory).build();
    }

    public AiPaperAnalysis.Response analyzePaper(AiPaperAnalysis.Request request) {
        return restClient.post()
                .uri("/api/v1/papers/analyze")
                .body(request)
                .retrieve()
                .body(AiPaperAnalysis.Response.class);
    }

    public AiGapVerification.Response verifyGap(AiGapVerification.Request request) {
        return restClient.post()
                .uri("/api/v1/verification/gaps/verify")
                .body(request)
                .retrieve()
                .body(AiGapVerification.Response.class);
    }
}
