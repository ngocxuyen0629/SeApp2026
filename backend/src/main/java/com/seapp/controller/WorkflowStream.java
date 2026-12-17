package com.seapp.controller;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import java.util.function.Function;
import java.util.function.Supplier;

import org.springframework.http.MediaType;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import com.seapp.client.WorkflowCheckpoint;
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
    private final UUID checkpointRun = checkpointRun();
    private boolean disconnected;

    private WorkflowStream(HttpServletResponse response) {
        this.response = response;
    }

    static void run(HttpServletResponse response, Function<Consumer<String>, ?> work) {
        runEvents(response, stream -> work.apply(stream));
    }

    static void runEvents(HttpServletResponse response, Function<WorkflowStream, ?> work) {
        response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
        response.setCharacterEncoding("UTF-8");
        response.setHeader("Cache-Control", "no-cache");
        response.setHeader("X-Accel-Buffering", "no");
        WorkflowStream stream = new WorkflowStream(response);
        stream.runWork(null, () -> work.apply(stream));
    }

    void paper(UUID paperId, Function<Consumer<String>, ?> work) {
        runWork(paperId, () -> work.apply(phase -> send(paperId, Map.of("type", "progress", "phase", phase))));
    }

    private void runWork(UUID paperId, Supplier<?> work) {
        UUID runId = paperId == null || checkpointRun == null ? checkpointRun
                : UUID.nameUUIDFromBytes((checkpointRun + ":" + paperId).getBytes(StandardCharsets.UTF_8));
        try (var checkpoint = new WorkflowCheckpoint(runId)) {
            send(paperId, Map.of("type", "result", "data", work.get()));
        } catch (ApiException ex) {
            error(paperId, ex.getStatus().value(), ex.getMessage());
        } catch (GapVerificationException ex) {
            error(paperId, ex.getStatus().value(), ex.getMessage());
        } catch (AiServiceException ex) {
            error(paperId, 502, ex.getMessage());
        } catch (ResourceNotFoundException ex) {
            error(paperId, 404, ex.getMessage());
        } catch (AccessDeniedException ex) {
            error(paperId, 403, "You don't have permission to do this.");
        } catch (RuntimeException ex) {
            log.error("Workflow failed while streaming", ex);
            error(paperId, 500, "The workflow could not be completed.");
        }
    }

    private static UUID checkpointRun() {
        var auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null || !(RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes attrs)) return null;
        var request = attrs.getRequest();
        String raw = request.getHeader("X-Workflow-Run");
        if (raw == null || raw.length() != 36) return null;
        try {
            UUID runId = UUID.fromString(raw);
            String scope = auth.getName() + ":" + request.getRequestURI() + ":" + runId;
            return UUID.nameUUIDFromBytes(scope.getBytes(StandardCharsets.UTF_8));
        } catch (IllegalArgumentException ex) {
            return null;
        }
    }

    @Override
    public void accept(String phase) {
        send(null, Map.of("type", "progress", "phase", phase));
    }

    private void error(UUID paperId, int status, String message) {
        send(paperId, Map.of("type", "error", "status", status, "message", message));
    }

    private synchronized void send(UUID paperId, Map<String, Object> event) {
        if (disconnected) return;
        if (paperId != null) {
            event = new HashMap<>(event);
            event.put("paperId", paperId);
        }
        try {
            response.getOutputStream().write(("data: " + JSON.writeValueAsString(event) + "\n\n")
                    .getBytes(java.nio.charset.StandardCharsets.UTF_8));
            response.flushBuffer();
        } catch (IOException ex) {
            disconnected = true;
        }
    }
}
