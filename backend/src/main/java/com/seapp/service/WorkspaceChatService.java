package com.seapp.service;

import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import com.seapp.client.ClarificationClient;
import com.seapp.enums.RelevanceStatus;
import com.seapp.exception.AiServiceException;
import com.seapp.repository.ProjectPaperRepository;
import lombok.RequiredArgsConstructor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
public class WorkspaceChatService {
    private final ProjectAccessService access;
    private final ProjectPaperRepository papers;
    private final PaperService paperService;
    private final ClarificationClient client;
    private final ObjectMapper json;
    private final TransactionTemplate tx;

    public JsonNode plan(UUID userId, UUID projectId, String text) {
        JsonNode input = tx.execute(status -> {
            var project = access.requireOwned(userId, projectId);
            var selections = papers.findAllByProject(projectId).stream()
                    .collect(Collectors.toMap(p -> p.getPaper().getId(), p -> p.getRelevanceStatus()));
            var ordered = paperService.matrix(userId, projectId, null).rows().stream()
                    .map(row -> Map.of("id", row.paper().id(), "title", row.paper().title(),
                            "selected", selections.get(row.paper().id()) == RelevanceStatus.SELECTED,
                            "excluded", selections.get(row.paper().id()) == RelevanceStatus.REJECTED)).toList();
            return json.valueToTree(Map.of("message", text, "original_idea", project.getOriginalIdea(), "papers", ordered));
        });
        try {
            return client.plan(projectId, input);
        } catch (RestClientException ex) {
            throw new AiServiceException("Chưa xác định được thao tác. Vui lòng thử lại hoặc dùng nút thao tác.", ex);
        }
    }
}
