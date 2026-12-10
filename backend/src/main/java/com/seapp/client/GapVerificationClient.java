package com.seapp.client;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.UUID;
import java.util.function.Consumer;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.MediaType;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import com.seapp.ai.AiGapVerification;
import com.seapp.exception.GapVerificationException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.ResourceAccessException;
import com.fasterxml.jackson.databind.ObjectMapper;

/** M6 uses its own service key and deadline without changing other AI workflows. */
@Component
public class GapVerificationClient {
    private final RestClient client;
    private final RestClient progressClient;
    public GapVerificationClient(@Value("${seapp.ai.base-url}") String baseUrl,
                                 @Value("${seapp.ai.service-key:}") String key) {
        var http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1)
                .connectTimeout(Duration.ofSeconds(5)).build();
        var factory = new JdkClientHttpRequestFactory(http);
        factory.setReadTimeout(Duration.ofSeconds(250));
        client = RestClient.builder().baseUrl(baseUrl).requestFactory(factory)
                .defaultHeader("X-Service-Key", key).build();
        var progressFactory = new JdkClientHttpRequestFactory(http);
        progressFactory.setReadTimeout(Duration.ofSeconds(3));
        progressClient = client.mutate().requestFactory(progressFactory).build();
    }

    public record Progress(String phase) { }

    public Progress progress(UUID runId) {
        try {
            return progressClient.get().uri("/api/v1/verification/gaps/verify/{runId}/progress", runId)
                    .retrieve().body(Progress.class);
        } catch (RestClientException ignored) {
            return null;
        }
    }

    public AiGapVerification.Response verifyGap(AiGapVerification.Request request) {
        return verifyGap(request, null);
    }

    public AiGapVerification.Response verifyGap(AiGapVerification.Request request, UUID runId) {
        return verifyGap(request, runId, null);
    }

    public AiGapVerification.Response verifyGap(AiGapVerification.Request request, UUID runId, Consumer<String> progress) {
        try {
            if (progress != null) {
                return AiWorkflowStream.post(client, "/api/v1/verification/gaps/verify/stream",
                        request, AiGapVerification.Response.class, progress);
            }
            var call = client.post().uri("/api/v1/verification/gaps/verify");
            if (runId != null) call.header("X-Verification-Run", runId.toString());
            var response = call.contentType(MediaType.APPLICATION_JSON).body(request).retrieve().body(AiGapVerification.Response.class);
            if (response == null) throw new GapVerificationException("M6_INVALID_OUTPUT", null);
            return response;
        } catch (RestClientResponseException ex) {
            String code = ex.getStatusCode().value() == 504 ? "M6_TIMEOUT"
                    : ex.getStatusCode().value() == 401 || ex.getStatusCode().value() == 503
                        ? "M6_CONFIGURATION" : "M6_PROVIDER_UNAVAILABLE";
            try {
                String upstream = new ObjectMapper().readTree(ex.getResponseBodyAsString()).path("error").asText();
                if (java.util.Set.of("M6_TIMEOUT", "M6_CONFIGURATION", "M6_INVALID_OUTPUT", "M6_PROVIDER_UNAVAILABLE",
                        "M6_CITATION_REQUIRED").contains(upstream)) code = upstream;
            } catch (java.io.IOException ignored) { /* safe status-based fallback */ }
            throw new GapVerificationException(code, ex);
        } catch (ResourceAccessException ex) {
            for (Throwable cause = ex; cause != null; cause = cause.getCause()) {
                if (cause instanceof java.net.http.HttpTimeoutException || cause instanceof java.net.SocketTimeoutException)
                    throw new GapVerificationException("M6_TIMEOUT", ex);
            }
            throw new GapVerificationException("M6_PROVIDER_UNAVAILABLE", ex);
        } catch (RestClientException ex) {
            throw new GapVerificationException("M6_INVALID_OUTPUT", ex);
        }
    }
}
