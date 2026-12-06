package com.seapp.service;

import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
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

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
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
    private final EntityManager entityManager;

    /** Opens (or re-opens) the project's session and returns its current state. */
    public JsonNode open(UUID userId, UUID projectId) {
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
        var body = turnBody(projectId, text, clientTurnId, expectedRevision);
        return mirror(projectId, call(() -> client.post(projectId, projectId, "turns", body)), true);
    }

    /** Profile action (set/skip/review/confirm/resolve/cancel); the body is validated by the AI service. */
    public JsonNode action(UUID userId, UUID projectId, JsonNode request) {
        owned(userId, projectId);
        if (request == null || !request.isObject()) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "The action is missing its content.");
        }
        ObjectNode body = ((ObjectNode) request).deepCopy();
        JsonNode findPapers = body.remove("findPapers");
        boolean searchOnAdvance = findPapers != null && findPapers.asBoolean(false)
                && "confirm".equals(body.path("action").asText());
        if (!body.hasNonNull("commandId")) {
            body.put("commandId", UUID.randomUUID().toString());
        }
        if (!body.hasNonNull("expectedRevision")) {
            body.put("expectedRevision", currentRevision(projectId));
        }
        return mirror(projectId, call(() -> client.post(projectId, projectId, "actions", body)), searchOnAdvance);
    }

    public JsonNode retry(UUID userId, UUID projectId, UUID clientTurnId, Integer expectedRevision) {
        owned(userId, projectId);
        var body = turnBody(projectId, null, clientTurnId, expectedRevision);
        return mirror(projectId, call(() -> client.post(projectId, projectId, "retry", body)), true);
    }

    public void streamTurn(UUID userId, UUID projectId, String text, UUID clientTurnId, Integer expectedRevision,
                           Consumer<JsonNode> emit) {
        owned(userId, projectId);
        var body = turnBody(projectId, text, clientTurnId, expectedRevision);
        var event = call(() -> client.streamTurn(projectId, text == null ? "retry" : "turns", body, objectMapper, emit));
        if ("done".equals(event.path("type").asText())) {
            mirror(projectId, event.path("view"), true);
        }
        emit.accept(event);
    }

    private ObjectNode turnBody(UUID projectId, String text, UUID clientTurnId, Integer expectedRevision) {
        var body = objectMapper.createObjectNode();
        body.put("clientTurnId", (clientTurnId == null ? UUID.randomUUID() : clientTurnId).toString());
        body.put("expectedRevision", revisionOr(projectId, expectedRevision));
        if (text != null) body.put("text", text);
        return body;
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
            if (code.is4xxClientError() && code.value() != 401 && code.value() != 403) {
                ErrorCode type = code.value() == 404 ? ErrorCode.RESOURCE_NOT_FOUND
                        : code.value() == 409 ? ErrorCode.CONFLICT : ErrorCode.INVALID_REQUEST;
                throw new ApiException(type, message, HttpStatus.valueOf(code.value()));
            }
            // 401/403 mean the backend itself is misconfigured (service key); the user cannot act on it
            throw new AiServiceException("The Clarify idea service returned an error: " + message, ex);
        } catch (RestClientException ex) {
            throw new AiServiceException("Could not reach the Clarify idea service: " + ex.getMessage(), ex);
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
        return mirror(projectId, view, false);
    }

    private JsonNode mirror(UUID projectId, JsonNode view, boolean searchOnAdvance) {
        JsonNode profile = view == null ? null : view.path("profile");
        if (profile == null || profile.isMissingNode() || profile.isNull() || !profile.hasNonNull("version")) {
            return view;
        }
        try {
            tx.executeWithoutResult(s -> {
                ResearchProject project = projectAccess.requireOwnedProject(projectId);
                // Serialize profile changes with benchmark discovery commits and selections.
                entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
                int version = profile.get("version").asInt();
                ClarificationStatus status = status(profile.path("clarificationStatus").asText(null));
                Map<String, Object> data = objectMapper.convertValue(profile.path("profileData"),
                        objectMapper.getTypeFactory().constructMapType(HashMap.class, String.class, Object.class));
                ProblemProfile row = profileRepository.findByProjectIdAndVersion(projectId, version)
                        .orElseGet(() -> ProblemProfile.builder()
                                .project(project)
                                .version(version)
                                .createdBy(profile.path("createdBy").asText("USER"))
                                .build());
                row.setProfileData(data == null ? new HashMap<>() : data);
                row.setClarificationStatus(status);
                profileRepository.save(row);
                String suggestedTitle = normalizeSuggestedTitle(view.path("suggestedTitle").asText(null));
                if (suggestedTitle != null) {
                    if (!project.isTitleLocked()) {
                        project.setTitle(suggestedTitle);
                        project.setTitleLocked(true);
                        project.setUpdatedAt(Instant.now());
                    }
                }
                // Only a confirmed profile completes the stage; a draft must not skip the conversation
                if (status == ClarificationStatus.CLARIFIED) {
                    boolean advanced = workflow.autoAdvanceIfEligible(projectId, JourneyStage.IDEA_CLARIFICATION);
                    if (advanced && searchOnAdvance) {
                        project.setAutomaticLiteratureProfileId(row.getId());
                    }
                }
            });
        } catch (RuntimeException ex) {
            // The AI session remains the source of truth; a failed mirror must not break the conversation
            log.warn("Could not mirror clarification profile for project {}", projectId, ex);
        }
        return view;
    }

    private static String normalizeSuggestedTitle(String value) {
        if (value == null) return null;
        String cleaned = value.trim().replaceAll("\\s+", " ")
                .replaceAll("^[\"'“”‘’`]+|[\"'“”‘’`.]+$", "").trim();
        if (cleaned.isEmpty()) return null;
        return cleaned.length() > 120 ? cleaned.substring(0, 120).trim() : cleaned;
    }

    private static ClarificationStatus status(String value) {
        try {
            return value == null ? ClarificationStatus.DRAFT : ClarificationStatus.valueOf(value);
        } catch (IllegalArgumentException ex) {
            return ClarificationStatus.DRAFT;
        }
    }
}
