package com.seapp.service;

import com.seapp.exception.AiServiceException;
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
import com.seapp.repository.LiteratureSearchRepository;
import com.seapp.repository.LiteratureSearchResultRepository;
import com.seapp.repository.ProblemProfileRepository;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

@Slf4j
@Service
public class LiteratureSearchService {

    private final AiScholarClient aiScholarClient;
    private final PaperService paperService;
    private final LiteratureSearchRepository searchRepository;
    private final LiteratureSearchResultRepository resultRepository;
    private final ProblemProfileRepository profileRepository;
    private final ProjectAccessService projectAccess;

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

        log.info("[paper-search] start project={} user={} provider={} source={} page={} perPage={} query='{}'",
                projectId, userId, provider, profile != null ? "profile:" + profile.getId() : "user-query",
                req.page(), req.perPage(), abbreviate(query));
        long startedNanos = System.nanoTime();

        LiteratureSearch search = new LiteratureSearch();
        search.setProject(project);
        if (profile != null) search.setProblemProfile(profile);
        search.setProvider(provider);
        search.setQueryText(query);
        search.setStatus(SearchStatus.RUNNING);
        search.setStartedAt(Instant.now());
        search = searchRepository.save(search);

        List<SearchResultItem> results = new ArrayList<>();
        try {
            List<PaperMetadata> metaList = aiScholarClient.search(
                    provider,
                    query,
                    req.perPage() == null ? 0 : req.perPage(),
                    req.page() == null ? 1 : req.page());
            int rank = 1;
            for (PaperMetadata meta : metaList) {
                Paper paper = paperService.upsertFromMetadata(meta);
                LiteratureSearchResult res = new LiteratureSearchResult();
                res.setSearch(search);
                res.setPaper(paper);
                res.setRankPosition(rank++);
                resultRepository.save(res);

                results.add(new SearchResultItem(
                        paperService.toDto(paper),
                        null,
                        res.getRankPosition()
                ));
            }
            search.setStatus(SearchStatus.COMPLETED);
            search.setResultCount(results.size());
            log.info("[paper-search] done project={} search={} provider={} results={} elapsedMs={}",
                    projectId, search.getId(), provider, results.size(), (System.nanoTime() - startedNanos) / 1_000_000);
        } catch (Exception e) {
            // Keep the cause in the log: the client only gets a generic message
            log.error("[paper-search] failed project={} search={} provider={} elapsedMs={} error={}",
                    projectId, search.getId(), provider, (System.nanoTime() - startedNanos) / 1_000_000,
                    e.getClass().getSimpleName() + ": " + e.getMessage(), e);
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
                projectId,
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
        List<LiteratureSearchResult> resList = resultRepository.findBySearch_Id(searchId);
        List<SearchResultItem> results = new ArrayList<>();
        for (LiteratureSearchResult r : resList) {
            results.add(new SearchResultItem(
                    paperService.toDto(r.getPaper()),
                    r.getRelevanceScore(),
                    r.getRankPosition()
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

    private static String abbreviate(String text) {
        return text.length() <= 120 ? text : text.substring(0, 120) + "...";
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