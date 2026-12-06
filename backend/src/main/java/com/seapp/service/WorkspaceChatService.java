package com.seapp.service;

import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import com.seapp.client.ClarificationClient;
import com.seapp.dto.gap.GapReference;
import com.seapp.entity.ResearchGap;
import com.seapp.enums.RelevanceStatus;
import com.seapp.exception.AiServiceException;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.ResearchGapRepository;
import com.seapp.repository.WorkspaceChatTurnRepository;
import lombok.RequiredArgsConstructor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
public class WorkspaceChatService {
    private final ProjectAccessService access;
    private final ProjectPaperRepository papers;
    private final ResearchGapRepository gaps;
    private final WorkspaceChatTurnRepository turns;
    private final PaperService paperService;
    private final ClarificationClient client;
    private final ObjectMapper json;
    private final TransactionTemplate tx;

    public JsonNode plan(UUID userId, UUID projectId, String text, UUID activeGapId, UUID gapReportId) {
        JsonNode input = tx.execute(status -> {
            var project = access.requireOwned(userId, projectId);
            var selections = papers.findAllByProject(projectId).stream()
                    .collect(Collectors.toMap(p -> p.getPaper().getId(), p -> p.getRelevanceStatus()));
            var ordered = paperService.matrix(userId, projectId, null).rows().stream()
                    .map(row -> Map.of("id", row.paper().id(), "title", row.paper().title(),
                            "selected", selections.get(row.paper().id()) == RelevanceStatus.SELECTED,
                            "excluded", selections.get(row.paper().id()) == RelevanceStatus.REJECTED)).toList();
            var current = gaps.findByProjectIdOrderByCreatedAtDesc(projectId);
            var byId = current.stream().collect(Collectors.toMap(ResearchGap::getId, ResearchGap::getTitle));
            var report = gapReportId == null ? List.<UUID>of() : turns.findByIdAndProjectId(gapReportId, projectId)
                    .filter(turn -> "gaps".equals(turn.getSection()) && turn.getGapReferences() != null)
                    .map(turn -> turn.getGapReferences().stream().map(GapReference::id).toList()).orElse(List.of());
            var gapIds = new LinkedHashSet<UUID>();
            if (activeGapId != null && byId.containsKey(activeGapId)) gapIds.add(activeGapId);
            report.stream().filter(byId::containsKey).forEach(gapIds::add);
            current.forEach(gap -> gapIds.add(gap.getId()));
            var references = gapIds.stream().limit(200).map(id -> new GapReference(id, byId.get(id))).toList();
            var payload = json.createObjectNode();
            payload.put("message", text);
            payload.put("original_idea", project.getOriginalIdea());
            payload.set("papers", json.valueToTree(ordered));
            payload.set("gaps", json.valueToTree(references));
            payload.set("gap_report", json.valueToTree(report));
            if (activeGapId != null && byId.containsKey(activeGapId)) payload.put("active_gap_id", activeGapId.toString());
            return payload;
        });
        try {
            return client.plan(projectId, input);
        } catch (RestClientException ex) {
            throw new AiServiceException("Could not tell which action to run. Try again or use an action button.", ex);
        }
    }
}
