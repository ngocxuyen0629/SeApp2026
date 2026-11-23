package com.seapp.service;

import com.seapp.exception.AiServiceException;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.client.AiScholarClient;
import com.seapp.dto.LiteratureSearchRequest;
import com.seapp.dto.LiteratureSearchResponse;
import com.seapp.dto.LiteratureSearchSummary;
import com.seapp.dto.PaperMetadata;
import com.seapp.dto.SearchResultItem;
import com.seapp.entity.LiteratureSearch;
import com.seapp.entity.LiteratureSearchResult;
import com.seapp.entity.Paper;
import com.seapp.entity.ProblemProfile;
import com.seapp.entity.ResearchProject;
import com.seapp.enums.SearchStatus;
import com.seapp.enums.ClarificationStatus;
import com.seapp.repository.LiteratureSearchRepository;
import com.seapp.repository.LiteratureSearchResultRepository;
import com.seapp.repository.ProblemProfileRepository;
import org.springframework.stereotype.Service;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.annotation.Transactional;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Service
public class LiteratureSearchService {

    private final AiScholarClient aiScholarClient;
    private final PaperService paperService;
    private final LiteratureSearchRepository searchRepository;
    private final LiteratureSearchResultRepository resultRepository;
    private final ProblemProfileRepository profileRepository;
    private final ProjectAccessService projectAccess;
    @PersistenceContext
    private EntityManager entityManager;

    public LiteratureSearchService(AiScholarClient aiScholarClient,
                                  PaperService paperService,
                                  LiteratureSearchRepository searchRepository,
                                  LiteratureSearchResultRepository resultRepository,
                                  ProblemProfileRepository profileRepository,
                                  ProjectAccessService projectAccess) {
        this.aiScholarClient = aiScholarClient;
        this.paperService = paperService;
        this.searchRepository = searchRepository;
        this.resultRepository = resultRepository;
        this.profileRepository = profileRepository;
        this.projectAccess = projectAccess;
    }

    @Transactional
    public LiteratureSearchResponse search(UUID userId, UUID projectId, LiteratureSearchRequest req) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);

        String provider = (req.provider() == null || req.provider().isBlank()) ? "openalex" : req.provider().toLowerCase();

        String query = (req.query() != null && !req.query().isBlank()) ? req.query().trim() : null;
        ProblemProfile profile = null;
        if (query == null && req.problemProfileId() != null) {
            profile = profileRepository.findById(req.problemProfileId()).orElse(null);
        } else if (query == null) {
            List<ProblemProfile> profiles = profileRepository.findByProjectIdOrderByVersionDesc(projectId);
            if (!profiles.isEmpty()) profile = profiles.get(0);
        }
        if (query == null) {
            query = buildQueryFromProfile(profile);
            if (query == null || query.isBlank()) {
                throw new IllegalArgumentException("Query is required (no problem profile found)");
            }
        }
        return execute(project, req, provider, query, profile, false);
    }

    @Transactional
    public LiteratureSearchResponse searchAfterClarification(UUID userId, UUID projectId) {
        var project = projectAccess.requireOwned(userId, projectId);
        // Serialize the first automatic search, including a retry from another tab.
        entityManager.refresh(project, LockModeType.PESSIMISTIC_WRITE);
        var existing = searchRepository.findByProjectIdAndAfterClarificationTrue(projectId);
        if (existing.isPresent()) return response(existing.get());

        if (project.getAutomaticLiteratureProfileId() == null) {
            throw new ApiException(ErrorCode.CONFLICT, "Cần xác nhận hồ sơ và chuyển sang bước tìm bài.", HttpStatus.CONFLICT);
        }
        var profile = profileRepository.findById(project.getAutomaticLiteratureProfileId())
                .filter(p -> p.getClarificationStatus() == ClarificationStatus.CLARIFIED)
                .orElseThrow(() -> new ApiException(ErrorCode.CONFLICT, "Không tìm thấy hồ sơ đã xác nhận.", HttpStatus.CONFLICT));
        // Clarification mirrors its initialSearchQuery verbatim in the profile's keywords field.
        Object keywords = profile.getProfileData().get("keywords");
        String query = keywords instanceof String value && !value.isBlank() ? value : project.getOriginalIdea();
        var request = new LiteratureSearchRequest(query, null, null, null, "openalex");
        var result = execute(project, request, "openalex", query, profile, true);
        for (var item : result.results()) {
            paperService.linkPaper(userId, projectId, item.paper().id());
        }
        return result;
    }

    private LiteratureSearchResponse execute(ResearchProject project, LiteratureSearchRequest req, String provider,
                                             String query, ProblemProfile profile, boolean afterClarification) {
        LiteratureSearch search = new LiteratureSearch();
        search.setProject(project);
        search.setAfterClarification(afterClarification);
        if (profile != null) search.setProblemProfile(profile);
        search.setProvider(provider);
        search.setQueryText(query);
        search.setStatus(SearchStatus.RUNNING);
        search.setStartedAt(Instant.now());
        search = searchRepository.save(search);

        List<SearchResultItem> results = new ArrayList<>();
        try {
            int perPage = req.perPage() == null ? 0 : req.perPage();
            int page = req.page() == null ? 1 : req.page();
            boolean newest = Boolean.TRUE.equals(req.newest());
            boolean mostCited = Boolean.TRUE.equals(req.mostCited());
            List<PaperMetadata> metaList = req.fromPublicationDate() == null && !newest && !mostCited && req.minCitations() == null
                    ? aiScholarClient.search(provider, query, perPage, page)
                    : aiScholarClient.search(provider, query, perPage, page, req.fromPublicationDate(), newest, mostCited, req.minCitations());
            int rank = 1;
            for (PaperMetadata meta : metaList) {
                Paper paper = paperService.upsertFromMetadata(meta);
                LiteratureSearchResult res = new LiteratureSearchResult();
                res.setSearch(search);
                res.setPaper(paper);
                res.setRankPosition(rank++);
                res.setCitationCount(meta.citationCount());
                resultRepository.save(res);

                results.add(new SearchResultItem(
                        paperService.toDto(paper),
                        null,
                        res.getRankPosition(),
                        res.getCitationCount()
                ));
            }
            search.setStatus(SearchStatus.COMPLETED);
            search.setResultCount(results.size());
        } catch (Exception e) {
            search.setStatus(SearchStatus.FAILED);
            search.setErrorMessage(e.getClass().getName() + ": " + e.getMessage());
        }
        search.setCompletedAt(Instant.now());
        searchRepository.save(search);

        if (search.getStatus() == SearchStatus.FAILED) {
            // Details stay in the stored search record; the client only learns the source is unavailable.
            throw new AiServiceException("Search failed: the literature source is unavailable, please try again later", null);
        }

        return new LiteratureSearchResponse(
                search.getId(),
                project.getId(),
                query,
                search.getStatus(),
                search.getResultCount(),
                results,
                search.getCreatedAt(),
                search.getCompletedAt()
        );
    }

    @Transactional(readOnly = true)
    public List<LiteratureSearchSummary> listByProject(UUID userId, UUID projectId) {
        projectAccess.requireOwned(userId, projectId);
        return searchRepository.findByProjectIdOrderByCreatedAtDesc(projectId).stream()
                .map(this::toSummary)
                .toList();
    }

    private LiteratureSearchSummary toSummary(LiteratureSearch search) {
        return new LiteratureSearchSummary(
                search.getId(),
                search.getProject().getId(),
                search.getProblemProfile() == null ? null : search.getProblemProfile().getId(),
                search.getProvider(),
                search.getQueryText(),
                search.getStatus(),
                search.getResultCount(),
                search.getErrorMessage(),
                search.getStartedAt(),
                search.getCompletedAt(),
                search.getCreatedAt()
        );
    }

    @Transactional(readOnly = true)
    public LiteratureSearchResponse getById(UUID userId, UUID searchId) {
        LiteratureSearch search = searchRepository.findById(searchId)
                .orElseThrow(() -> new IllegalArgumentException("Search not found: " + searchId));
        projectAccess.requireOwned(userId, search.getProject().getId());
        return response(search);
    }

    private LiteratureSearchResponse response(LiteratureSearch search) {
        List<LiteratureSearchResult> resList = resultRepository.findBySearch_IdOrderByRankPositionAsc(search.getId());
        List<SearchResultItem> results = new ArrayList<>();
        for (LiteratureSearchResult r : resList) {
            results.add(new SearchResultItem(
                    paperService.toDto(r.getPaper()),
                    r.getRelevanceScore(),
                    r.getRankPosition(),
                    r.getCitationCount()
            ));
        }
        return new LiteratureSearchResponse(
                search.getId(),
                search.getProject().getId(),
                search.getQueryText(),
                search.getStatus(),
                search.getResultCount(),
                results,
                search.getCreatedAt(),
                search.getCompletedAt()
        );
    }

    private String buildQueryFromProfile(ProblemProfile profile) {
        if (profile == null || profile.getProfileData() == null) return null;
        Object kw = profile.getProfileData().get("keywords");
        if (kw != null) {
            String s = kw.toString().replace(";", " ").replace(",", " ");
            if (!s.isBlank()) return s.trim();
        }
        Object topic = profile.getProfileData().get("topic");
        if (topic != null && !topic.toString().isBlank()) return topic.toString();
        return null;
    }
}
