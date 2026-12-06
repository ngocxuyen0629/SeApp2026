package com.seapp.controller;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.UUID;
import java.util.function.Consumer;

import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.seapp.dto.ApiResponse;
import com.seapp.dto.clarification.RetryRequest;
import com.seapp.dto.clarification.TurnRequest;
import com.seapp.exception.AiServiceException;
import com.seapp.security.CustomUserDetails;
import com.seapp.service.ClarificationService;

import io.swagger.v3.oas.annotations.security.SecurityRequirement;
import io.swagger.v3.oas.annotations.tags.Tag;
import jakarta.servlet.http.HttpServletResponse;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;

/** Authenticated gateway to the M2 clarification module (the AI service key never leaves the backend). */
@RestController
@RequestMapping("/api/projects/{projectId}/clarification")
@RequiredArgsConstructor
@SecurityRequirement(name = "bearerAuth")
@Tag(name = "Clarification", description = "Problem clarification conversation (M2)")
public class ClarificationController {

    private final ClarificationService clarification;
    private final ObjectMapper json;

    /** Opens the project's session if needed and returns its state. */
    @PostMapping("/session")
    public ResponseEntity<ApiResponse<JsonNode>> open(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(clarification.open(user.getId(), projectId));
    }

    @GetMapping("/session")
    public ResponseEntity<ApiResponse<JsonNode>> get(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(clarification.get(user.getId(), projectId));
    }

    @PostMapping("/turns")
    public ResponseEntity<ApiResponse<JsonNode>> turn(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody TurnRequest request) {
        return ApiResponse.success(clarification.turn(user.getId(), projectId, request.text(),
                request.clientTurnId(), request.expectedRevision()));
    }

    @PostMapping("/actions")
    public ResponseEntity<ApiResponse<JsonNode>> action(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @RequestBody JsonNode request) {
        return ApiResponse.success(clarification.action(user.getId(), projectId, request));
    }

    @PostMapping("/retry")
    public ResponseEntity<ApiResponse<JsonNode>> retry(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @Valid @RequestBody RetryRequest request) {
        return ApiResponse.success(clarification.retry(user.getId(), projectId, request.clientTurnId(),
                request.expectedRevision()));
    }

    @PostMapping(value = "/turns/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public void streamTurn(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
                           @Valid @RequestBody TurnRequest request, HttpServletResponse response) {
        stream(response, emit -> clarification.streamTurn(user.getId(), projectId, request.text(),
                request.clientTurnId(), request.expectedRevision(), emit));
    }

    @PostMapping(value = "/retry/stream", produces = MediaType.TEXT_EVENT_STREAM_VALUE)
    public void streamRetry(@AuthenticationPrincipal CustomUserDetails user, @PathVariable UUID projectId,
                            @Valid @RequestBody RetryRequest request, HttpServletResponse response) {
        stream(response, emit -> clarification.streamTurn(user.getId(), projectId, null,
                request.clientTurnId(), request.expectedRevision(), emit));
    }

    private void stream(HttpServletResponse response, Consumer<Consumer<JsonNode>> run) {
        Consumer<JsonNode> emit = event -> {
            if (!response.isCommitted()) {
                response.setContentType(MediaType.TEXT_EVENT_STREAM_VALUE);
                response.setCharacterEncoding("UTF-8");
                response.setHeader("Cache-Control", "no-cache");
                response.setHeader("X-Accel-Buffering", "no");
            }
            try {
                var writer = response.getWriter();
                writer.write("data: " + json.writeValueAsString(event) + "\n\n");
                writer.flush();
            } catch (IOException ex) {
                throw new UncheckedIOException(ex);
            }
        };
        try {
            run.accept(emit);
        } catch (AiServiceException ex) {
            if (!response.isCommitted()) throw ex;
            emit.accept(json.createObjectNode().put("type", "error").put("status", 502)
                    .put("message", "Lost connection to the Clarify idea service. Reload to check the last turn."));
        }
    }

    @GetMapping("/messages")
    public ResponseEntity<ApiResponse<JsonNode>> messages(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId, @RequestParam(required = false) Integer afterSequence) {
        return ApiResponse.success(clarification.messages(user.getId(), projectId, afterSequence));
    }

    @GetMapping("/profiles")
    public ResponseEntity<ApiResponse<JsonNode>> profiles(@AuthenticationPrincipal CustomUserDetails user,
            @PathVariable UUID projectId) {
        return ApiResponse.success(clarification.profiles(user.getId(), projectId));
    }
}
