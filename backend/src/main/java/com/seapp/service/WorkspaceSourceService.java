package com.seapp.service;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.HashSet;
import java.util.UUID;

import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;

import com.seapp.client.ClarificationClient;
import com.seapp.dto.PaperMetadata;
import com.seapp.dto.SourceToolRequest;
import com.seapp.entity.Paper;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperRepository;

import lombok.RequiredArgsConstructor;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
public class WorkspaceSourceService {
    private final ProjectAccessService access;
    private final ProjectPaperRepository papers;
    private final PaperService paperService;
    private final ClarificationClient client;
    private final TransactionTemplate tx;
    private final ObjectMapper json;

    public record SourcePaper(UUID id, PaperMetadata metadata) { }

    public List<SourcePaper> fetch(UUID userId, UUID projectId, SourceToolRequest request) {
        JsonNode input = tx.execute(status -> {
            access.requireOwned(userId, projectId);
            var body = new LinkedHashMap<String, Object>();
            body.put("action", request.action());
            body.put("limit", request.limit() == null ? 20 : request.limit());
            if ("recommend_papers".equals(request.action())) {
                if (request.paper_id() != null || request.doi() != null || request.relation() != null) {
                    throw new IllegalArgumentException("Related-paper suggestions need a list of seed papers.");
                }
                List<UUID> positive = request.paper_ids() == null ? List.of() : request.paper_ids();
                List<UUID> negative = request.exclude_paper_ids() == null ? List.of() : request.exclude_paper_ids();
                if (positive.isEmpty() || !java.util.Collections.disjoint(positive, negative)) {
                    throw new IllegalArgumentException("Seed papers are required, and a paper cannot be both kept and avoided.");
                }
                body.put("provider", "semanticscholar");
                body.put("positive_ids", identifiers(projectId, positive));
                body.put("negative_ids", identifiers(projectId, negative));
            } else {
                if (request.paper_ids() != null || request.exclude_paper_ids() != null ||
                        (request.paper_id() == null) == (request.doi() == null)) {
                    throw new IllegalArgumentException("Provide exactly one paper or DOI.");
                }
                boolean traverse = "explore_citations".equals(request.action());
                if (traverse != (request.relation() != null) || (traverse && request.paper_id() == null)) {
                    throw new IllegalArgumentException("Choose a project paper and a citation direction.");
                }
                if (request.paper_id() == null) {
                    body.put("provider", "openalex");
                    body.put("external_id", request.doi());
                } else {
                    Paper paper = ownedPaper(projectId, request.paper_id());
                    String provider = "semanticscholar".equals(paper.getSourceProvider()) ? "semanticscholar" : "openalex";
                    body.put("provider", provider);
                    body.put("external_id", identifier(paper, provider));
                }
                if (traverse) body.put("relation", request.relation());
            }
            return json.valueToTree(body);
        });

        List<PaperMetadata> metadata;
        try {
            metadata = client.sources(projectId, input);
        } catch (RestClientException error) {
            throw new AiServiceException("Could not get data from the paper source; it may be limiting requests. Please try again later.", error);
        }
        if ("get_paper_details".equals(request.action())) {
            return metadata.stream().limit(1).map(m -> new SourcePaper(request.paper_id(), m)).toList();
        }
        return tx.execute(status -> {
            access.requireOwned(userId, projectId);
            var result = new LinkedHashMap<UUID, SourcePaper>();
            for (PaperMetadata meta : metadata.stream().limit(request.limit() == null ? 20 : request.limit()).toList()) {
                if (meta.title() == null || meta.title().isBlank()) continue;
                Paper paper = paperService.upsertFromMetadata(meta);
                result.putIfAbsent(paper.getId(), new SourcePaper(paper.getId(), meta));
            }
            return List.copyOf(result.values());
        });
    }

    private Paper ownedPaper(UUID projectId, UUID id) {
        return papers.findByProjectIdAndPaperId(projectId, id)
                .orElseThrow(() -> new ResourceNotFoundException("Paper is not in this project: " + id)).getPaper();
    }

    private List<String> identifiers(UUID projectId, List<UUID> ids) {
        if (new HashSet<>(ids).size() != ids.size()) throw new IllegalArgumentException("Seed papers contain duplicates.");
        return ids.stream().map(id -> identifier(ownedPaper(projectId, id), "semanticscholar")).distinct().toList();
    }

    private String identifier(Paper paper, String provider) {
        if (provider.equals(paper.getSourceProvider()) && paper.getExternalId() != null && !paper.getExternalId().isBlank()) {
            return paper.getExternalId();
        }
        if (paper.getDoi() != null && !paper.getDoi().isBlank()) {
            return "semanticscholar".equals(provider) ? "DOI:" + paper.getDoi() : paper.getDoi();
        }
        throw new IllegalArgumentException("Paper “" + paper.getTitle() + "” has no DOI or ID that the source supports. Choose another paper.");
    }
}
