package com.seapp.controller;

import java.io.IOException;
import java.util.Map;
import java.util.function.Consumer;
import java.util.function.Function;

import org.springframework.http.MediaType;
import org.springframework.security.access.AccessDeniedException;

import com.seapp.exception.ApiException;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.GapVerificationException;
import com.seapp.exception.ResourceNotFoundException;

import jakarta.servlet.http.HttpServletResponse;
import lombok.extern.slf4j.Slf4j;
import tools.jackson.databind.json.JsonMapper;

/** Flush milestones as work happens; persist the outcome even if the browser leaves. */
@Slf4j
final class WorkflowStream implements Consumer<String> {
    private static final JsonMapper JSON = new JsonMapper();
    private final HttpServletResponse response;
    private boolean disconnected;

    private WorkflowStream(HttpServletResponse response) {
        this.response = response;
    }

    static void run(HttpServletResponse response, Function<Consumer<String>, ?> work) {
        response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
        response.setCharacterEncoding("UTF-8");
        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("X-Accel-Buffering", "no");
        WorkflowStream stream = new WorkflowStream(response);
        try {
            stream.send(Map.of("type", "result", "data", work.apply(stream)));
        } catch (ApiException ex) {
            stream.error(ex.getStatus().value(), ex.getMessage());
        } catch (GapVerificationException ex) {
            stream.error(ex.getStatus().value(), ex.getMessage());
        } catch (AiServiceException ex) {
            stream.error(502, ex.getMessage());
        } catch (ResourceNotFoundException ex) {
            stream.error(404, ex.getMessage());
        } catch (AccessDeniedException ex) {
            stream.error(403, "You don't have permission to do this.");
        } catch (RuntimeException ex) {
            log.error("Workflow failed while streaming", ex);
            stream.error(500, "The workflow could not be completed.");
        }
    }

    @Override
    public void accept(String phase) {
        send(Map.of("type", "progress", "phase", phase));
    }

    private void error(int status, String message) {
        send(Map.of("type", "error", "status", status, "message", message));
    }

    private void send(Map<String, ?> event) {
        if (disconnected) return;
        try {
            response.getOutputStream().write(("data: " + JSON.writeValueAsString(event) + "\n\n")
                    .getBytes(java.nio.charset.StandardCharsets.UTF_8));
            response.flushBuffer();
        } catch (IOException ex) {
            disconnected = true;
        }
    }
}
