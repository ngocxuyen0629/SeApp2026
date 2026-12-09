package com.seapp.controller;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.*;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.springframework.core.MethodParameter;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.method.support.*;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import com.seapp.client.GapVerificationClient;
import com.seapp.entity.User;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.GapVerificationService;
import com.seapp.exception.GlobalExceptionHandler;
import com.seapp.ai.AiGapVerification;
import java.util.List;

class GapVerificationClientContractTest {
    private void check(int upstreamStatus, String code, int expectedStatus) throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/api/v1/verification/gaps/verify", exchange -> {
            if (!"test-service-key".equals(exchange.getRequestHeaders().getFirst("X-Service-Key"))) {
                exchange.sendResponseHeaders(401, -1); exchange.close(); return;
            }
            var bytes = ("{\"error\":\"" + code + "\",\"message\":\"private-token-do-not-forward\"}").getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(upstreamStatus, bytes.length);
            exchange.getResponseBody().write(bytes); exchange.close();
        });
        server.start();
        try {
            var client = new GapVerificationClient("http://127.0.0.1:" + server.getAddress().getPort(), "test-service-key");
            var service = mock(GapVerificationService.class);
            when(service.verify(any(), any(), any())).thenAnswer(i -> {
                 client.verifyGap(new AiGapVerification.Request(new AiGapVerification.GapInput("Gap", "Description", "OTHER"), List.of(), "", 1, 1, true, List.of()));
                return null;
            });
            var mvc = MockMvcBuilders.standaloneSetup(new GapVerificationController(service))
                .setControllerAdvice(new GlobalExceptionHandler())
                .setCustomArgumentResolvers(new HandlerMethodArgumentResolver() {
                    public boolean supportsParameter(MethodParameter p) { return p.getParameterType() == CustomUserDetails.class; }
                    public Object resolveArgument(MethodParameter p, ModelAndViewContainer m, NativeWebRequest w,
                            org.springframework.web.bind.support.WebDataBinderFactory f) {
                        return new CustomUserDetails(User.builder().id(UUID.randomUUID()).build());
                    }
                }).build();
            mvc.perform(post("/api/projects/" + UUID.randomUUID() + "/gaps/" + UUID.randomUUID() + "/verification"))
                .andExpect(status().is(expectedStatus)).andExpect(jsonPath("$.errorCode").value(code))
                .andExpect(content().string(org.hamcrest.Matchers.not(org.hamcrest.Matchers.containsString("private-token"))));
        } finally { server.stop(0); }
    }
    @Test void timeoutKeeps504AndSafeM6Code() throws Exception { check(504, "M6_TIMEOUT", 504); }
    @Test void invalidOutputHasDistinctSafeCode() throws Exception { check(502, "M6_INVALID_OUTPUT", 502); }
    @Test void configurationHasDistinctSafeCode() throws Exception { check(503, "M6_CONFIGURATION", 503); }
}
