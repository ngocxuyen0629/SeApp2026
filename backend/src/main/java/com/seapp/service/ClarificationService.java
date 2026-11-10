package com.seapp.service;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;

import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;
import com.seapp.client.ClarificationClient;
import com.seapp.entity.ProblemProfile;
import com.seapp.entity.ResearchProject;
import com.seapp.enums.ClarificationStatus;
import com.seapp.enums.JourneyStage;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.repository.ProblemProfileRepository;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

/**
 * M2 integration. One clarification session per project: the session id is the project id, so the session
 * can always be found again and a repeated "open" is idempotent on the AI side. Every call checks that the
 * project belongs to the user, then mirrors the latest profile snapshot into {@code problem_profiles}.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class ClarificationService {

    private final ProjectAccessService projectAccess;
    private final ClarificationClient client;
    private final ProblemProfileRepository profileRepository;
    private final WorkflowEngineService workflow;
    private final ObjectMapper objectMapper;
    private final TransactionTemplate tx;

    /** Opens (or re-opens) the project's session and returns its current state. */
    public JsonNode open(UUID userId, UUID projectId) {
        log.info("[profile] open session project={} user={}", projectId, userId);
        ResearchProject project = tx.execute(s -> projectAccess.requireOwned(userId, projectId));
        ObjectNode body = objectMapper.createObjectNode();
        body.put("sessionId", projectId.toString());
        body.put("originalIdea", project.getOriginalIdea());
        body.put("initialVersion", 1);
        return mirror(projectId, call(() -> client.createSession(projectId, body)));
    }

    public JsonNode get(UUID userId, UUID projectId) {
        owned(userId, projectId);
        return mirror(projectId, call(() -> client.getSession(projectId, projectId)));
    }

    /** Sends a user message. {@code clientTurnId} and {@code expectedRevision} are filled in when absent. */
    public JsonNode turn(UUID userId, UUID projectId, String text, UUID clientTurnId, Integer expectedRevision) {
        owned(userId, projectId);
        // Message text is user content: log its length only
        log.info("[profile] turn project={} user={} turn={} revision={} textLen={}", projectId, userId, clientTurnId,
                expectedRevision, text == null ? 0 : text.length());
        ObjectNode body = objectMapper.createObjectNode();
        body.put("clientTurnId", (clientTurnId == null ? UUID.randomUUID() : clientTurnId).toString());
        body.put("expectedRevision", revisionOr(projectId, expectedRevision));
        body.put("text", text);
        return mirror(projectId, call(() -> client.post(projectId, projectId, "turns", body)));
    }

    /** Profile action (set/skip/review/confirm/resolve/cancel); the body is validated by the AI service. */
    public JsonNode action(UUID userId, UUID projectId, JsonNode request) {
        owned(userId, projectId);
        log.info("[profile] action project={} user={} action={} field={}", projectId, userId,
                request == null ? null : request.path("action").asText(null),
                request == null ? null : request.path("field").asText(null));
        if (request == null || !request.isObject()) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Thiếu nội dung thao tác");
        }
        ObjectNode body = ((ObjectNode) request).deepCopy();
        if (!body.hasNonNull("commandId")) {
            body.put("commandId", UUID.randomUUID().toString());
        }
        if (!body.hasNonNull("expectedRevision")) {
            body.put("expectedRevision", currentRevision(projectId));
        }
        return mirror(projectId, call(() -> client.post(projectId, projectId, "actions", body)));
    }

    public JsonNode retry(UUID userId, UUID projectId, UUID clientTurnId, Integer expectedRevision) {
        owned(userId, projectId);
        log.info("[profile] retry project={} user={} turn={} revision={}", projectId, userId, clientTurnId, expectedRevision);
        ObjectNode body = objectMapper.createObjectNode();
        body.put("clientTurnId", clientTurnId.toString());
        body.put("expectedRevision", revisionOr(projectId, expectedRevision));
        return mirror(projectId, call(() -> client.post(projectId, projectId, "retry", body)));
    }

    public JsonNode messages(UUID userId, UUID projectId, Integer afterSequence) {
        owned(userId, projectId);
        return call(() -> client.getList(projectId, projectId, "messages", afterSequence));
    }

    public JsonNode profiles(UUID userId, UUID projectId) {
        owned(userId, projectId);
        return call(() -> client.getList(projectId, projectId, "profiles", null));
    }

    // ---- helpers ---------------------------------------------------------------------------------

    private void owned(UUID userId, UUID projectId) {
        tx.executeWithoutResult(s -> projectAccess.requireOwned(userId, projectId));
    }

    private int revisionOr(UUID projectId, Integer given) {
        return given != null ? given : currentRevision(projectId);
    }

    private int currentRevision(UUID projectId) {
        JsonNode session = call(() -> client.getSession(projectId, projectId));
        return session == null ? 0 : session.path("revision").asInt(0);
    }

    /** Maps AI-service failures: 4xx stay 4xx (the caller can fix them), everything else is a bad gateway. */
    private <T> T call(Supplier<T> request) {
        try {
            return request.get();
        } catch (RestClientResponseException ex) {
            HttpStatusCode code = ex.getStatusCode();
            String message = errorMessage(ex);
            log.warn("[profile] AI service responded {} message={}", code.value(), message);
            if (code.is4xxClientError() && code.value() != 401 && code.value() != 403) {
                ErrorCode type = code.value() == 404 ? ErrorCode.RESOURCE_NOT_FOUND
                        : code.value() == 409 ? ErrorCode.CONFLICT : ErrorCode.INVALID_REQUEST;
                throw new ApiException(type, message, HttpStatus.valueOf(code.value()));
            }
            // 401/403 mean the backend itself is misconfigured (service key); the user cannot act on it
            throw new AiServiceException("Dịch vụ làm rõ ý tưởng lỗi: " + message, ex);
        } catch (RestClientException ex) {
            log.error("[profile] AI service unreachable error={}", ex.getMessage());
            throw new AiServiceException("Không kết nối được dịch vụ làm rõ ý tưởng: " + ex.getMessage(), ex);
        }
    }

    private String errorMessage(RestClientResponseException ex) {
        try {
            JsonNode body = objectMapper.readTree(ex.getResponseBodyAsString());
            String code = body.path("errorCode").asText("");
            String message = body.path("message").asText("");
            if (!code.isEmpty() || !message.isEmpty()) {
                return (code.isEmpty() ? "" : code + ": ") + message;
            }
        } catch (Exception ignored) {
            // not the module's error envelope
        }
        return "HTTP " + ex.getStatusCode().value();
    }

    /** Stores the profile snapshot of a session view (idempotent per project and version). */
    private JsonNode mirror(UUID projectId, JsonNode view) {
        JsonNode profile = view == null ? null : view.path("profile");
        if (profile == null || profile.isMissingNode() || profile.isNull() || !profile.hasNonNull("version")) {
            return view;
        }
        try {
            tx.executeWithoutResult(s -> {
                int version = profile.get("version").asInt();
                ClarificationStatus status = status(profile.path("clarificationStatus").asText(null));
                Map<String, Object> data = objectMapper.convertValue(profile.path("profileData"),
                        objectMapper.getTypeFactory().constructMapType(HashMap.class, String.class, Object.class));
                ProblemProfile row = profileRepository.findByProjectIdAndVersion(projectId, version)
                        .orElseGet(() -> ProblemProfile.builder()
                                .project(projectAccess.requireOwnedProject(projectId))
                                .version(version)
                                .createdBy(profile.path("createdBy").asText("USER"))
                                .build());
                row.setProfileData(data == null ? new HashMap<>() : data);
                row.setClarificationStatus(status);
                profileRepository.save(row);
                log.info("[profile] mirrored project={} version={} status={}", projectId, version, status);
                // Only a confirmed profile completes the stage; a draft must not skip the conversation
                if (status == ClarificationStatus.CLARIFIED) {
                    workflow.autoAdvanceIfEligible(projectId, JourneyStage.IDEA_CLARIFICATION);
                }
            });
        } catch (RuntimeException ex) {
            // The AI session remains the source of truth; a failed mirror must not break the conversation
            log.warn("Could not mirror clarification profile for project {}", projectId, ex);
        }
        return view;
    }

    private static ClarificationStatus status(String value) {
        try {
            return value == null ? ClarificationStatus.DRAFT : ClarificationStatus.valueOf(value);
        } catch (IllegalArgumentException ex) {
            return ClarificationStatus.DRAFT;
        }
    }
}
