package com.seapp.service;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.seapp.dto.paper.AddPaperRequest;
import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.dto.paper.PaperDetailDto;
import com.seapp.dto.paper.PaperDto;
import com.seapp.dto.paper.ResearchMatrixDto;
import com.seapp.entity.Evidence;
import com.seapp.entity.Paper;
import com.seapp.entity.PaperAnalysis;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchProject;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.PaperAnalysisRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProjectPaperRepository;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
@Transactional
public class PaperService {

    private final ProjectAccessService projectAccess;
    private final PaperRepository paperRepository;
    private final ProjectPaperRepository projectPaperRepository;
    private final PaperAnalysisRepository analysisRepository;
    private final EvidenceRepository evidenceRepository;
    private final PaperMapper mapper;

    /** Adds a paper to the project, reusing an existing Paper row when the DOI / provider id matches. */
    public PaperDetailDto addPaper(UUID userId, UUID projectId, AddPaperRequest req) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);

        Paper paper = findExisting(req).orElseGet(() -> paperRepository.save(Paper.builder()
                .title(req.title().strip())
                .doi(blankToNull(req.doi()))
                .abstractText(blankToNull(req.abstractText()))
                .publicationYear(req.publicationYear())
                .publicationVenue(blankToNull(req.publicationVenue()))
                .sourceUrl(blankToNull(req.sourceUrl()))
                .sourceProvider(blankToNull(req.sourceProvider()))
                .externalId(blankToNull(req.externalId()))
                .authors(mapper.toJson(req.authors() == null ? List.of() : req.authors()))
                .build()));

        ProjectPaper link = projectPaperRepository.findByProjectIdAndPaperId(projectId, paper.getId())
                .orElseGet(() -> projectPaperRepository.save(ProjectPaper.builder()
                        .project(project)
                        .paper(paper)
                        .build()));
        return detailOf(link, null);
    }

    @Transactional(readOnly = true)
    public List<PaperDetailDto> list(UUID userId, UUID projectId) {
        projectAccess.requireOwned(userId, projectId);
        List<ProjectPaper> links = projectPaperRepository.findAllByProject(projectId);
        Map<UUID, PaperAnalysisDto> latest = latestAnalyses(projectId, links);
        return links.stream().map(l -> detailOf(l, latest.get(l.getPaper().getId()))).toList();
    }

    @Transactional(readOnly = true)
    public PaperDetailDto detail(UUID userId, UUID projectId, UUID paperId) {
        projectAccess.requireOwned(userId, projectId);
        ProjectPaper link = projectPaperRepository.findByProjectIdAndPaperId(projectId, paperId)
                .orElseThrow(() -> new ResourceNotFoundException("Bài báo không thuộc dự án: " + paperId));
        return detailOf(link, latestAnalyses(projectId, List.of(link)).get(paperId));
    }

    /** Side-by-side comparison; rows follow the order of paperIds, or all project papers when it is empty. */
    @Transactional(readOnly = true)
    public ResearchMatrixDto matrix(UUID userId, UUID projectId, List<UUID> paperIds) {
        projectAccess.requireOwned(userId, projectId);
        List<ProjectPaper> links = projectPaperRepository.findAllByProject(projectId);
        if (paperIds != null && !paperIds.isEmpty()) {
            Map<UUID, ProjectPaper> byPaper = links.stream()
                    .collect(Collectors.toMap(l -> l.getPaper().getId(), l -> l));
            links = paperIds.stream().distinct().map(byPaper::get).filter(l -> l != null).toList();
        }
        Map<UUID, PaperAnalysisDto> latest = latestAnalyses(projectId, links);
        List<ResearchMatrixDto.Row> rows = new ArrayList<>();
        for (ProjectPaper l : links) {
            PaperAnalysisDto a = latest.get(l.getPaper().getId());
            rows.add(new ResearchMatrixDto.Row(mapper.toDto(l.getPaper()), a != null,
                    a != null ? a.fields() : emptyCells()));
        }
        return new ResearchMatrixDto(PaperAnalysisService.FIELDS, rows);
    }

    /** Trace a claim back to its source excerpt, paper and location. */
    @Transactional(readOnly = true)
    public EvidenceDto evidence(UUID userId, UUID projectId, UUID evidenceId) {
        projectAccess.requireOwned(userId, projectId);
        Evidence e = evidenceRepository.findByIdAndProjectId(evidenceId, projectId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy evidence: " + evidenceId));
        return mapper.toDto(e);
    }

    private Map<UUID, PaperAnalysisDto> latestAnalyses(UUID projectId, List<ProjectPaper> links) {
        Map<UUID, PaperAnalysis> analyses = new HashMap<>();
        for (ProjectPaper l : links) {
            analysisRepository.findFirstByProjectIdAndPaperIdOrderByVersionDesc(projectId, l.getPaper().getId())
                    .ifPresent(a -> analyses.put(l.getPaper().getId(), a));
        }
        Set<UUID> ids = analyses.values().stream().map(PaperAnalysis::getId).collect(Collectors.toSet());
        Map<UUID, List<Evidence>> evidenceByAnalysis = ids.isEmpty() ? Map.of()
                : evidenceRepository.findByPaperAnalysisIdIn(ids).stream()
                        .collect(Collectors.groupingBy(e -> e.getPaperAnalysis().getId()));
        Map<UUID, PaperAnalysisDto> out = new HashMap<>();
        analyses.forEach((paperId, a) -> out.put(paperId,
                mapper.toDto(a, evidenceByAnalysis.getOrDefault(a.getId(), List.of()))));
        return out;
    }

    private PaperDetailDto detailOf(ProjectPaper l, PaperAnalysisDto analysis) {
        return new PaperDetailDto(mapper.toDto(l.getPaper()), l.getRelevanceStatus(), l.getReadingStatus(),
                l.getUserNote(), analysis);
    }

    private Map<String, AnalysisFieldDto> emptyCells() {
        Map<String, AnalysisFieldDto> cells = new LinkedHashMap<>();
        PaperAnalysisService.FIELDS.forEach(f -> cells.put(f, new AnalysisFieldDto("Unknown", false, List.of())));
        return cells;
    }

    private Optional<Paper> findExisting(AddPaperRequest req) {
        if (req.doi() != null && !req.doi().isBlank()) {
            Optional<Paper> byDoi = paperRepository.findByDoiIgnoreCase(req.doi().strip());
            if (byDoi.isPresent()) {
                return byDoi;
            }
        }
        if (req.sourceProvider() != null && req.externalId() != null) {
            return paperRepository.findBySourceProviderAndExternalId(req.sourceProvider(), req.externalId());
        }
        return Optional.empty();
    }

    private static String blankToNull(String s) {
        return s == null || s.isBlank() ? null : s.strip();
    }
}
