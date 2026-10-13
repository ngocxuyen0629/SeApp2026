package com.seapp.config;

import org.springframework.boot.context.properties.ConfigurationProperties;

@ConfigurationProperties(prefix = "seapp")
public record SeAppProperties(Security security, Ai ai, OpenAlex openalex, Workflow workflow) {
    public record Security(String jwtSecret, long jwtExpirationMinutes, String allowedOrigins) {}
    public record Ai(String baseUrl, int timeoutSeconds) {}
    public record OpenAlex(String baseUrl, String mailto, int perPage) {}
    public record Workflow(int maxIterations, int maxSearchesPerGap) {}
}
