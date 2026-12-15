package com.seapp.service;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;

import com.seapp.dto.PaperMetadata;
import com.seapp.dto.paper.AddPaperRequest;
import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.PaperAnalysisDto;
import com.seapp.dto.paper.PaperDetailDto;
import com.seapp.dto.paper.PaperDto;
import com.seapp.dto.paper.PaperRankDto;
import com.seapp.dto.paper.ResearchMatrixDto;
import com.seapp.dto.paper.UpdateProjectPaperRequest;
import com.seapp.enums.AnalysisScope;
import com.seapp.enums.JourneyStage;
import com.seapp.enums.RelevanceStatus;
import com.seapp.entity.Evidence;
import com.seapp.entity.Paper;
import com.seapp.entity.PaperAnalysis;
import com.seapp.entity.ProjectPaper;
import com.seapp.entity.ResearchProject;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.EvidenceRepository;
import com.seapp.repository.PaperAnalysisRepository;
import com.seapp.repository.PaperRepository;
import com.seapp.repository.ProjectPaperPdfRepository;
import com.seapp.repository.ProjectPaperRepository;

import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
@Transactional
public class PaperService {

    public static final int MAX_COMPARISON_PAPERS = 10;

    private final ProjectAccessService projectAccess;
    private final PaperRepository paperRepository;
    private final ProjectPaperRepository projectPaperRepository;
    private final ProjectPaperPdfRepository uploadedPdfs;
    private final PaperAnalysisRepository analysisRepository;
    private final EvidenceRepository evidenceRepository;
    private final PaperMapper mapper;
    private final PaperRanker ranker;
    private final WorkflowEngineService workflow;
    @PersistenceContext
    private EntityManager entityManager;

    /** Adds a paper to the project, reusing an existing Paper row when the DOI / provider id matches. */
    public PaperDetailDto addPaper(UUID userId, UUID projectId, AddPaperRequest req) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);
        entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);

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

    /** Links a paper that already exists (typically a literature-search result) to the project. */
    public PaperDetailDto linkPaper(UUID userId, UUID projectId, UUID paperId) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);
        Paper paper = paperRepository.findById(paperId)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy bài báo: " + paperId));

        entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
        var existing = projectPaperRepository.findByProjectIdAndPaperId(projectId, paper.getId());
        ProjectPaper link = existing.orElseGet(() -> projectPaperRepository.save(ProjectPaper.builder()
                        .project(project)
                        .paper(paper)
                        .build()));
        return new PaperDetailDto(mapper.toDto(paper), link.getRelevanceStatus(), link.getReadingStatus(),
                link.getUserNote(), null, existing.isEmpty());
    }

    /** Updates the reading state / note of a paper inside the project. */
    public PaperDetailDto updateProjectPaper(UUID userId, UUID projectId, UUID paperId,
            UpdateProjectPaperRequest req) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);
        // Serialize changes to the selection before reading the paper or counting available slots.
        entityManager.lock(project, LockModeType.PESSIMISTIC_WRITE);
        ProjectPaper link = projectPaperRepository.findByProjectIdAndPaperId(projectId, paperId)
                .orElseThrow(() -> new ResourceNotFoundException("Bài báo không thuộc dự án: " + paperId));

        if (req.relevanceStatus() == RelevanceStatus.SELECTED && link.getRelevanceStatus() != RelevanceStatus.SELECTED
                && projectPaperRepository.countByProjectIdAndRelevanceStatus(projectId, RelevanceStatus.SELECTED)
                        >= MAX_COMPARISON_PAPERS) {
            throw new ApiException(ErrorCode.CONFLICT,
                    "You can compare up to " + MAX_COMPARISON_PAPERS + " papers. Remove one before adding another.",
                    HttpStatus.CONFLICT);
        }
        if (req.relevanceStatus() != null) {
            link.setRelevanceStatus(req.relevanceStatus());
        }
        if (req.readingStatus() != null) {
            link.setReadingStatus(req.readingStatus());
        }
        if (req.userNote() != null) {
            link.setUserNote(req.userNote());
        }
        link.setReviewedAt(Instant.now());
        ProjectPaper saved = projectPaperRepository.save(link);
        if (req.relevanceStatus() == RelevanceStatus.SELECTED) {
            workflow.autoAdvanceIfEligible(projectId, JourneyStage.LITERATURE_DISCOVERY);
        }
        return detailOf(saved, null);
    }

    /** Removes the paper from the project. The Paper row itself is kept so it can be linked again later. */
    public void removeProjectPaper(UUID userId, UUID projectId, UUID paperId) {
        projectAccess.requireOwned(userId, projectId);
        ProjectPaper link = projectPaperRepository.findByProjectIdAndPaperId(projectId, paperId)
                .orElseThrow(() -> new ResourceNotFoundException("Bài báo không thuộc dự án: " + paperId));
        projectPaperRepository.delete(link);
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

    /**
     * Side-by-side comparison, each row carrying its rank within the project. Rows follow the order of
     * paperIds when given, otherwise they are sorted best-ranked first.
     */
    @Transactional(readOnly = true)
    public ResearchMatrixDto matrix(UUID userId, UUID projectId, List<UUID> paperIds) {
        projectAccess.requireOwned(userId, projectId);
        List<ProjectPaper> all = projectPaperRepository.findAllByProject(projectId);
        Map<UUID, PaperAnalysisDto> latest = latestAnalyses(projectId, all);

        // Rank against the whole project so a paper's rank does not change with the selected subset.
        Map<UUID, PaperRankDto> ranks = ranker.rank(all.stream()
                .map(l -> new PaperRanker.Candidate(mapper.toDto(l.getPaper()), l.getRelevanceStatus(),
                        latest.get(l.getPaper().getId())))
                .toList());

        List<ProjectPaper> links = all;
        if (paperIds != null && !paperIds.isEmpty()) {
            Map<UUID, ProjectPaper> byPaper = all.stream()
                    .collect(Collectors.toMap(l -> l.getPaper().getId(), l -> l));
            links = paperIds.stream().distinct().map(byPaper::get).filter(l -> l != null).toList();
        } else {
            links = all.stream().sorted(Comparator.comparingInt(l -> ranks.get(l.getPaper().getId()).rank())).toList();
        }
        List<ResearchMatrixDto.Row> rows = new ArrayList<>();
        for (ProjectPaper l : links) {
            PaperAnalysisDto a = latest.get(l.getPaper().getId());
            rows.add(new ResearchMatrixDto.Row(mapper.toDto(l.getPaper()), a != null,
                    ranks.get(l.getPaper().getId()), a != null ? a.fields() : emptyCells(),
                    a == null ? null : a.analysisScope()));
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

    /** Creates (or reuses) a Paper row from provider metadata returned by the AI service. */
    public Paper upsertFromMetadata(PaperMetadata meta) {
        Paper existing = null;
        if (meta.doi() != null && !meta.doi().isBlank()) {
            existing = paperRepository.findByDoiIgnoreCase(meta.doi().strip()).orElse(null);
        }
        if (existing == null && meta.sourceProvider() != null && meta.externalId() != null) {
            existing = paperRepository.findBySourceProviderAndExternalId(meta.sourceProvider(), meta.externalId())
                    .orElse(null);
        }
        if (existing != null) {
            return existing;
        }
        return paperRepository.save(Paper.builder()
                .title(meta.title() == null ? "" : meta.title())
                .doi(blankToNull(meta.doi()))
                .abstractText(blankToNull(meta.abstractText()))
                .publicationYear(meta.publicationYear())
                .publicationVenue(blankToNull(meta.venue()))
                .citationCount(meta.citationCount())
                .sourceUrl(blankToNull(meta.sourceUrl()))
                .sourceProvider(blankToNull(meta.sourceProvider()))
                .externalId(blankToNull(meta.externalId()))
                .authors(mapper.toJson(meta.authors() == null ? List.of() : meta.authors()))
                .metadata(blankToNull(meta.metadataJson()))
                .build());
    }

    @Transactional(readOnly = true)
    public Paper findPaper(UUID id) {
        return paperRepository.findById(id)
                .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy bài báo: " + id));
    }

    public PaperDto toDto(Paper paper) {
        return mapper.toDto(paper);
    }

    private Map<UUID, PaperAnalysisDto> latestAnalyses(UUID projectId, List<ProjectPaper> links) {
        Map<UUID, PaperAnalysis> analyses = new HashMap<>();
        for (ProjectPaper l : links) {
            UUID paperId = l.getPaper().getId();
            analysisRepository.findFirstByProjectIdAndPaperIdOrderByVersionDesc(projectId, paperId)
                    .filter(analysis -> matchesLatestPdf(projectId, paperId, analysis))
                    .ifPresent(analysis -> analyses.put(paperId, analysis));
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

    private boolean matchesLatestPdf(UUID projectId, UUID paperId, PaperAnalysis analysis) {
        String currentSha = uploadedPdfs
                .findFirstByProjectIdAndPaperIdAndConfirmedAtIsNotNullOrderByConfirmedAtDescIdDesc(
                        projectId, paperId, ProjectPaperPdfRepository.Revision.class)
                .map(ProjectPaperPdfRepository.Revision::getSha256)
                .orElse(null);
        return analysis.getAnalysisScope() == AnalysisScope.ABSTRACT
                || Objects.equals(currentSha, analysis.getSourcePdfSha256());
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
