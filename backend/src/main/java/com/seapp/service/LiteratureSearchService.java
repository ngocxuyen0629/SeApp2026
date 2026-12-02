package com.seapp.service;

import com.seapp.exception.AiServiceException;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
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
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;

@Service
public class LiteratureSearchService {

    public enum View { RANKED, VERIFIED, SCREENED }

    private static final String SEMANTIC_SCHOLAR = "semanticscholar";

    private static final Pattern PUBLICATION_START_YEAR = Pattern.compile(
            "\\b(?:published|publications?|publication\\s+(?:dates?|years?)|xuất\\s+bản|công\\s+bố)\\s+"
            + "(?:from|since|in\\s+or\\s+after|từ|kể\\s+từ|(?<exclusive>after|sau))\\s+"
            + "(?:năm\\s+|(?:the\\s+)?year\\s+)?(?<year>[1-9]\\d{3})\\b"
            + "(?!\\s*(?:[./–—-]\\s*\\d|(?:to|through|until|đến|tới)\\s+(?:năm\\s+)?\\d{4}\\b))",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
    private static final Pattern PUBLICATION_EXCLUSION_PREFIX = Pattern.compile(
            "\\b(?:exclud(?:e|ing)|omit(?:ting)?|(?:do\\s+not|don['’]t)\\s+(?:include|use|consider)"
            + "|loại\\s+trừ|bỏ\\s+qua|không\\s+(?:lấy|dùng|chọn|bao\\s+gồm|sử\\s+dụng))\\b[^.!?;\\r\\n]*$"
            + "|\\b(?:not(?:\\s+be)?|không(?:\\s+được)?)\\s+$",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CHARACTER_CLASS);
    private static final Pattern PUBLICATION_EXCLUSION_SUFFIX = Pattern.compile(
            "\\s+(?:(?:are|(?:should|must)\\s+be)\\s+excluded|(?:bị|cần)\\s+loại\\s+trừ)\\b",
            Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CHARACTER_CLASS);

    private final AiScholarClient aiScholarClient;
    private final PaperService paperService;
    private final LiteratureSearchRepository searchRepository;
    private final LiteratureSearchResultRepository resultRepository;
    private final ProblemProfileRepository profileRepository;
    private final ProjectAccessService projectAccess;
    private final TransactionTemplate tx;
    private final ObjectMapper json;
    private final Map<UUID, CompletableFuture<LiteratureSearchResponse>> automaticInFlight = new ConcurrentHashMap<>();
    @PersistenceContext
    private EntityManager entityManager;

    public LiteratureSearchService(AiScholarClient aiScholarClient,
                                  PaperService paperService,
                                  LiteratureSearchRepository searchRepository,
                                  LiteratureSearchResultRepository resultRepository,
                                  ProblemProfileRepository profileRepository,
                                  ProjectAccessService projectAccess, TransactionTemplate tx, ObjectMapper json) {
        this.aiScholarClient = aiScholarClient;
        this.paperService = paperService;
        this.searchRepository = searchRepository;
        this.resultRepository = resultRepository;
        this.profileRepository = profileRepository;
        this.projectAccess = projectAccess;
        this.tx = tx;
        this.json = json;
    }

    public LiteratureSearchResponse search(UUID userId, UUID projectId, LiteratureSearchRequest req) {
        var plan = Objects.requireNonNull(tx.execute(status -> planSearch(userId, projectId, req)));
        var loaded = fetch(plan);
        return tx.execute(status -> persist(plan, loaded, false));
    }

    private record SearchPlan(ResearchProject project, LiteratureSearchRequest request, String provider, String query,
                              ProblemProfile profile, boolean benchmark, UUID benchmarkRunId) { }

    private record Lookup(AiScholarClient.BenchmarkResults stages, List<PaperMetadata> papers, LocalDate cutoff) { }

    private SearchPlan planSearch(UUID userId, UUID projectId, LiteratureSearchRequest req) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);

        String provider = (req.provider() == null || req.provider().isBlank())
                ? SEMANTIC_SCHOLAR : req.provider().strip().toLowerCase(Locale.ROOT);

        String query = (req.query() != null && !req.query().isBlank()) ? req.query().trim() : null;
        boolean profileSearch = query == null;
        ProblemProfile profile = req.problemProfileId() == null
                ? profileRepository.findFirstByProjectIdAndClarificationStatusOrderByVersionDesc(
                        projectId, ClarificationStatus.CLARIFIED).orElse(null)
                : profileRepository.findByIdAndProjectId(req.problemProfileId(), projectId)
                        .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy hồ sơ của dự án."));
        if (query == null) {
            ProblemProfile queryProfile = profile == null
                    ? profileRepository.findByProjectIdOrderByVersionDesc(projectId).stream().findFirst().orElse(null)
                    : profile;
            query = buildQueryFromProfile(queryProfile);
            if (query == null || query.isBlank()) {
                throw new IllegalArgumentException("Query is required (no problem profile found)");
            }
            if (profile == null) profile = queryProfile;
        }
        boolean benchmark = profileSearch && SEMANTIC_SCHOLAR.equals(provider)
                && !Boolean.TRUE.equals(req.newest()) && !Boolean.TRUE.equals(req.mostCited())
                && req.minCitations() == null && (req.page() == null || req.page() == 1);
        return new SearchPlan(project, req, provider, query, profile, benchmark, benchmark ? UUID.randomUUID() : null);
    }

    public LiteratureSearchResponse searchAfterClarification(UUID userId, UUID projectId) {
        tx.executeWithoutResult(status -> projectAccess.requireOwned(userId, projectId));
        var work = new CompletableFuture<LiteratureSearchResponse>();
        var prior = automaticInFlight.putIfAbsent(projectId, work);
        if (prior != null) {
            try {
                return prior.join();
            } catch (CompletionException ex) {
                if (ex.getCause() instanceof RuntimeException failure) throw failure;
                throw ex;
            }
        }
        try {
            var result = runAutomaticSearch(userId, projectId);
            work.complete(result);
            return result;
        } catch (RuntimeException | Error failure) {
            work.completeExceptionally(failure);
            throw failure;
        } finally {
            automaticInFlight.remove(projectId, work);
        }
    }

    private LiteratureSearchResponse runAutomaticSearch(UUID userId, UUID projectId) {
        var existing = tx.execute(status -> searchRepository.findByProjectIdAndAfterClarificationTrue(projectId)
                .map(this::response).orElse(null));
        if (existing != null) return existing;
        var plan = Objects.requireNonNull(tx.execute(status -> automaticPlan(userId, projectId)));
        var loaded = fetch(plan);
        return tx.execute(status -> {
            var project = projectAccess.requireOwned(userId, projectId);
            // Only serialize persistence. Network calls can take minutes.
            entityManager.refresh(project, LockModeType.PESSIMISTIC_WRITE);
            var saved = searchRepository.findByProjectIdAndAfterClarificationTrue(projectId);
            if (saved.isPresent()) return response(saved.get());
            if (!Objects.equals(project.getAutomaticLiteratureProfileId(), plan.profile().getId())) {
                throw new ApiException(ErrorCode.CONFLICT, "Hồ sơ đã thay đổi trong lúc tìm bài.", HttpStatus.CONFLICT);
            }
            var result = persist(new SearchPlan(project, plan.request(), plan.provider(), plan.query(), plan.profile(), true,
                    plan.benchmarkRunId()), loaded, true);
            for (var item : result.results()) paperService.linkPaper(userId, projectId, item.paper().id());
            return result;
        });
    }

    private SearchPlan automaticPlan(UUID userId, UUID projectId) {
        var project = projectAccess.requireOwned(userId, projectId);
        if (project.getAutomaticLiteratureProfileId() == null) {
            throw new ApiException(ErrorCode.CONFLICT, "Cần xác nhận hồ sơ và chuyển sang bước tìm bài.", HttpStatus.CONFLICT);
        }
        var profile = profileRepository.findByIdAndProjectId(project.getAutomaticLiteratureProfileId(), projectId)
                .filter(p -> p.getClarificationStatus() == ClarificationStatus.CLARIFIED)
                .orElseThrow(() -> new ApiException(ErrorCode.CONFLICT, "Không tìm thấy hồ sơ đã xác nhận.", HttpStatus.CONFLICT));
        // Clarification mirrors its initialSearchQuery verbatim in the profile's keywords field.
        Object keywords = profile.getProfileData() == null ? null : profile.getProfileData().get("keywords");
        String query = keywords instanceof String value && !value.isBlank() ? value : project.getOriginalIdea();
        var request = new LiteratureSearchRequest(query, null, null, null, SEMANTIC_SCHOLAR);
        return new SearchPlan(project, request, SEMANTIC_SCHOLAR, query, profile, true, profile.getId());
    }

    private Lookup fetch(SearchPlan plan) {
        var req = plan.request();
        int perPage = req.perPage() == null ? 0 : req.perPage();
        int page = req.page() == null ? 1 : req.page();
        boolean newest = Boolean.TRUE.equals(req.newest());
        boolean mostCited = Boolean.TRUE.equals(req.mostCited());
        LocalDate explicitCutoff = req.fromPublicationDate();
        LocalDate cutoff = explicitCutoff;
        LocalDate confirmedCutoff = profilePublicationCutoff(plan.profile());
        if (confirmedCutoff != null && (cutoff == null || confirmedCutoff.isAfter(cutoff))) cutoff = confirmedCutoff;
        if (explicitCutoff != null && explicitCutoff.isAfter(LocalDate.now())) return new Lookup(null, List.of(), explicitCutoff);

        int limit = perPage > 0 ? Math.min(20, perPage) : 20;
        var staged = plan.benchmark() ? tryBenchmark(plan, explicitCutoff, confirmedCutoff, limit) : null;
        if (staged != null && staged.candidates() != null && !staged.candidates().isEmpty()) {
            // Modern AI applies the profile cutoff to each search scope.
            return new Lookup(staged, List.of(), staged.baselines() == null ? cutoff : explicitCutoff);
        }
        if (cutoff != null && cutoff.isAfter(LocalDate.now())) return new Lookup(staged, List.of(), cutoff);
        try {
            int pageSize = plan.benchmark() ? limit : perPage;
            var papers = cutoff == null && !newest && !mostCited && req.minCitations() == null
                    ? aiScholarClient.search(plan.provider(), plan.query(), pageSize, page)
                    : aiScholarClient.search(plan.provider(), plan.query(), pageSize, page, cutoff, newest, mostCited, req.minCitations());
            return new Lookup(staged, papers, cutoff);
        } catch (Exception unavailable) {
            if (staged != null && ((staged.sota() != null && !staged.sota().isEmpty())
                    || (staged.baselines() != null && !staged.baselines().isEmpty()))) {
                return new Lookup(staged, List.of(), cutoff);
            }
            throw new AiServiceException("Search failed: the literature source is unavailable, please try again later", unavailable);
        }
    }

    private LiteratureSearchResponse persist(SearchPlan plan, Lookup loaded, boolean afterClarification) {
        LiteratureSearch search = new LiteratureSearch();
        search.setProject(plan.project());
        search.setAfterClarification(afterClarification);
        if (plan.profile() != null) search.setProblemProfile(plan.profile());
        search.setProvider(plan.provider());
        search.setQueryText(plan.query());
        search.setStatus(SearchStatus.RUNNING);
        search.setStartedAt(Instant.now());
        search = searchRepository.save(search);

        List<SearchResultItem> results = new ArrayList<>();
        try {
            if (loaded.stages() != null && loaded.stages().sota() != null && !loaded.stages().sota().isEmpty()) {
                search.setBenchmarkSota(loaded.stages().sota());
            }
            if (loaded.stages() != null && loaded.stages().baselines() != null) {
                var baselines = loaded.stages().baselines();
                search.setBenchmarkBaselines(baselines);
                search.setBenchmarkSearch(!baselines.isEmpty());
            }
            if (loaded.stages() != null && loaded.stages().candidates() != null && !loaded.stages().candidates().isEmpty()) {
                search.setBenchmarkSearch(true);
                results = persistStages(search, loaded.stages(), loaded.cutoff());
            } else {
                var seen = new java.util.HashSet<UUID>();
                for (PaperMetadata meta : loaded.papers()) {
                    Paper paper = storePaper(meta, loaded.cutoff());
                    if (paper == null || !seen.add(paper.getId())) continue;
                    var result = newResult(search, paper, meta);
                    result.setRankPosition(results.size() + 1);
                    resultRepository.save(result);
                    results.add(item(result, View.RANKED));
                }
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
                plan.project().getId(),
                plan.query(),
                search.getStatus(),
                search.getResultCount(),
                results,
                search.getCreatedAt(),
                search.getCompletedAt(),
                search.getBenchmarkSota(),
                search.getBenchmarkBaselines()
        );
    }

    private AiScholarClient.BenchmarkResults tryBenchmark(SearchPlan plan, LocalDate cutoff, LocalDate profileCutoff, int limit) {
        var profile = plan.profile();
        if (profile == null || profile.getClarificationStatus() != ClarificationStatus.CLARIFIED
                || profile.getProfileData() == null || !(profile.getProfileData().get("fields") instanceof Map<?, ?> fields)) {
            return null;
        }
        try {
            if (profileCutoff != null) {
                return aiScholarClient.benchmarkSearch(plan.query(), plan.project().getOriginalIdea(), fields,
                        cutoff, profileCutoff, limit, plan.benchmarkRunId());
            }
            return aiScholarClient.benchmarkSearch(plan.query(), plan.project().getOriginalIdea(), fields,
                    cutoff, limit, plan.benchmarkRunId());
        } catch (RestClientException unavailable) {
            return null;
        }
    }

    private Paper storePaper(PaperMetadata meta, LocalDate cutoff) {
        if (cutoff != null && (meta.publicationYear() == null || meta.publicationYear() < cutoff.getYear())) return null;
        Paper paper = paperService.upsertFromMetadata(meta);
        return cutoff == null || paper.getPublicationYear() == null || paper.getPublicationYear() >= cutoff.getYear()
                ? paper : null;
    }

    private LiteratureSearchResult newResult(LiteratureSearch search, Paper paper, PaperMetadata meta) {
        var row = new LiteratureSearchResult();
        row.setSearch(search);
        row.setPaper(paper);
        row.setCitationCount(meta.citationCount());
        return row;
    }

    private List<SearchResultItem> persistStages(LiteratureSearch search, AiScholarClient.BenchmarkResults staged, LocalDate cutoff) {
        var byPaper = new LinkedHashMap<UUID, LiteratureSearchResult>();
        var bySource = new HashMap<String, LiteratureSearchResult>();
        for (PaperMetadata meta : staged.candidates()) {
            if (meta.externalId() == null || bySource.containsKey(meta.externalId())) continue;
            Paper paper = storePaper(meta, cutoff);
            if (paper == null) continue;
            var row = byPaper.get(paper.getId());
            if (row == null) {
                row = newResult(search, paper, meta);
                row.setScreenedPosition(byPaper.size() + 1);
                row.setRawResult(meta.metadataJson());
                byPaper.put(paper.getId(), row);
            }
            bySource.put(meta.externalId(), row);
        }
        int verified = 0;
        for (String id : staged.verified() == null ? List.<String>of() : staged.verified()) {
            var row = bySource.get(id);
            if (row != null && row.getVerifiedPosition() == null) row.setVerifiedPosition(++verified);
        }
        var ranked = new ArrayList<SearchResultItem>();
        for (String id : staged.ranked() == null ? List.<String>of() : staged.ranked()) {
            var row = bySource.get(id);
            if (row == null || row.getVerifiedPosition() == null || row.getRankPosition() != null) continue;
            row.setRankPosition(ranked.size() + 1);
            ranked.add(item(row, View.RANKED));
        }
        resultRepository.saveAll(byPaper.values());
        return ranked;
    }

    @Transactional(readOnly = true)
    public List<LiteratureSearchSummary> listByProject(UUID userId, UUID projectId) {
        projectAccess.requireOwned(userId, projectId);
        return searchRepository.findByProjectIdOrderByCreatedAtDesc(projectId).stream()
                .map(this::toSummary)
                .toList();
    }

    private LiteratureSearchSummary toSummary(LiteratureSearch search) {
        var benchmarks = new LinkedHashSet<String>();
        if (search.getBenchmarkSota() != null) {
            search.getBenchmarkSota().forEach(item -> benchmarks.add(item.benchmark()));
        }
        if (search.getBenchmarkBaselines() != null) {
            search.getBenchmarkBaselines().forEach(item -> benchmarks.add(item.benchmark()));
        }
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
                search.getCreatedAt(),
                search.isBenchmarkSearch(),
                benchmarks.stream().toList()
        );
    }

    @Transactional(readOnly = true)
    public LiteratureSearchResponse getById(UUID userId, UUID searchId) {
        return getById(userId, searchId, View.RANKED);
    }

    @Transactional(readOnly = true)
    public LiteratureSearchResponse getById(UUID userId, UUID searchId, View view) {
        LiteratureSearch search = searchRepository.findById(searchId)
                .orElseThrow(() -> new IllegalArgumentException("Search not found: " + searchId));
        projectAccess.requireOwned(userId, search.getProject().getId());
        return response(search, view);
    }

    private LiteratureSearchResponse response(LiteratureSearch search) {
        return response(search, View.RANKED);
    }

    private LiteratureSearchResponse response(LiteratureSearch search, View view) {
        List<SearchResultItem> results = resultRepository.findBySearch_IdOrderByRankPositionAsc(search.getId()).stream()
                .filter(row -> position(row, view) != null)
                .sorted(Comparator.comparing(row -> position(row, view)))
                .map(row -> item(row, view)).toList();
        return new LiteratureSearchResponse(
                search.getId(),
                search.getProject().getId(),
                search.getQueryText(),
                search.getStatus(),
                results.size(),
                results,
                search.getCreatedAt(),
                search.getCompletedAt(),
                search.getBenchmarkSota(),
                search.getBenchmarkBaselines()
        );
    }

    private Integer position(LiteratureSearchResult row, View view) {
        return switch (view) {
            case SCREENED -> row.getScreenedPosition();
            case VERIFIED -> row.getVerifiedPosition();
            case RANKED -> row.getRankPosition();
        };
    }

    private SearchResultItem item(LiteratureSearchResult row, View view) {
        String fullTextSource = null;
        if (row.getRawResult() != null) {
            try {
                fullTextSource = json.readTree(row.getRawResult()).path("m3FullTextSource").asString(null);
            } catch (JacksonException malformedLegacyResult) {
                // Historical searches can be displayed without a full-text status.
            }
        }
        return new SearchResultItem(paperService.toDto(row.getPaper()), row.getRelevanceScore(),
                position(row, view), row.getCitationCount(), fullTextSource);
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

    private static LocalDate profilePublicationCutoff(ProblemProfile profile) {
        if (profile == null || profile.getClarificationStatus() != ClarificationStatus.CLARIFIED
                || profile.getProfileData() == null
                || !(profile.getProfileData().get("fields") instanceof Map<?, ?> fields)
                || !(fields.get("constraints") instanceof List<?> constraints)) return null;

        LocalDate cutoff = null;
        for (Object entry : constraints) {
            if (!(entry instanceof Map<?, ?> constraint) || !(constraint.get("value") instanceof String value)
                    || Boolean.TRUE.equals(constraint.get("deferred"))
                    || Boolean.TRUE.equals(constraint.get("not_applicable"))) continue;
            var match = PUBLICATION_START_YEAR.matcher(value);
            var exclusionPrefix = PUBLICATION_EXCLUSION_PREFIX.matcher(value);
            var exclusionSuffix = PUBLICATION_EXCLUSION_SUFFIX.matcher(value);
            while (match.find()) {
                if (exclusionPrefix.region(0, match.start()).find()
                        || exclusionSuffix.region(match.end(), value.length()).lookingAt()) continue;
                int year = Integer.parseInt(match.group("year"));
                if (match.group("exclusive") != null) year++;
                LocalDate start = LocalDate.of(year, 1, 1);
                if (cutoff == null || start.isAfter(cutoff)) cutoff = start;
            }
        }
        return cutoff;
    }
}
