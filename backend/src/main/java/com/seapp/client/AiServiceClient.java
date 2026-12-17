package com.seapp.client;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.function.Consumer;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.seapp.ai.AiGapVerification;
import com.seapp.ai.AiGapGeneration;
import com.seapp.ai.AiPaperAnalysis;
import com.seapp.dto.paper.MatrixFindings;

@Component
public class AiServiceClient {

    private static final ObjectMapper JSON = new ObjectMapper();
    private final RestClient restClient;
    /** Gap generation runs a multi-step LLM graph (up to ~270 s), so it needs a longer read timeout. */
    private final RestClient gapRestClient;
    /** Paper analysis may fetch an open-access PDF before extracting cited findings. */
    private final RestClient analysisRestClient;
    private final RestClient pdfMetadataRestClient;
    @Value("${seapp.ai.service-key:}")
    private String workflowServiceKey;

    public AiServiceClient(@Value("${seapp.ai.base-url}") String baseUrl,
            @Value("${seapp.ai.timeout-seconds}") long timeoutSeconds,
            @Value("${seapp.ai.gap-timeout-seconds:300}") long gapTimeoutSeconds,
            @Value("${seapp.ai.analysis-timeout-seconds:300}") long analysisTimeoutSeconds) {
        this.restClient = build(baseUrl, timeoutSeconds);
        this.gapRestClient = build(baseUrl, gapTimeoutSeconds);
        this.analysisRestClient = build(baseUrl, analysisTimeoutSeconds);
        this.pdfMetadataRestClient = build(baseUrl, 5);
    }

    private static RestClient build(String baseUrl, long readTimeoutSeconds) {
        JdkClientHttpRequestFactory factory = new JdkClientHttpRequestFactory(
                HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1) // uvicorn does not speak h2c upgrade
                        .connectTimeout(Duration.ofSeconds(5)).build());
        factory.setReadTimeout(Duration.ofSeconds(readTimeoutSeconds));
        return RestClient.builder().baseUrl(baseUrl).requestFactory(factory).build();
    }

    public AiGapGeneration.Response generateGaps(AiGapGeneration.Request request) {
        return gapRestClient.post()
                .uri("/api/v1/gaps/generate")
                .body(request)
                .retrieve()
                .body(AiGapGeneration.Response.class);
    }

    public AiGapGeneration.Response generateGaps(AiGapGeneration.Request request, Consumer<String> progress) {
        return AiWorkflowStream.post(gapRestClient, "/api/v1/gaps/generate/stream", request, AiGapGeneration.Response.class,
                progress, workflowServiceKey);
    }

    public AiPaperAnalysis.Response analyzePaper(AiPaperAnalysis.Request request) {
        return analysisRestClient.post()
                .uri("/api/v1/papers/analyze")
                .body(request)
                .retrieve()
                .body(AiPaperAnalysis.Response.class);
    }

    public AiPaperAnalysis.Response analyzePaper(AiPaperAnalysis.Request request, Consumer<String> progress) {
        return AiWorkflowStream.post(analysisRestClient, "/api/v1/papers/analyze/stream", request, AiPaperAnalysis.Response.class,
                progress, workflowServiceKey);
    }
    public MatrixFindings.Response writeMatrixFindings(MatrixFindings.Request request) {
        return analysisRestClient.post()
                .uri("/api/v1/papers/key-findings")
                .body(request)
                .retrieve()
                .body(MatrixFindings.Response.class);
    }

    public MatrixFindings.Response writeMatrixFindings(MatrixFindings.Request request, Consumer<String> progress) {
        return AiWorkflowStream.post(analysisRestClient, "/api/v1/papers/key-findings/stream",
                request, MatrixFindings.Response.class, progress, workflowServiceKey);
    }

    public record PdfMetadata(String title, String author, Boolean titleMatches) {}

    public PdfMetadata readPdfMetadata(byte[] pdf) {
        return readPdfMetadata(pdf, null);
    }

    public PdfMetadata readPdfMetadata(byte[] pdf, String expectedTitle) {
        return pdfMetadataRestClient.post()
                .uri(builder -> {
                    var path = builder.path("/api/v1/papers/pdf-metadata");
                    return expectedTitle == null ? path.build() : path.queryParam("expectedTitle", "{title}").build(expectedTitle);
                })
                .contentType(MediaType.APPLICATION_PDF)
                .body(pdf)
                .retrieve()
                .body(PdfMetadata.class);
    }

    public AiGapVerification.Response verifyGap(AiGapVerification.Request request) {
        return restClient.post()
                .uri("/api/v1/verification/gaps/verify")
                .contentType(MediaType.APPLICATION_JSON)
                .body(json(request))
                .retrieve()
                .body(AiGapVerification.Response.class);
    }

    private static String json(Object value) {
        try {
            return JSON.writeValueAsString(value);
        } catch (JsonProcessingException ex) {
            throw new IllegalArgumentException("Không thể tạo yêu cầu xác minh gap", ex);
        }
    }
}
