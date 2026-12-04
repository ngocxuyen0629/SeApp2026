package com.seapp.service;

import com.seapp.exception.AiServiceException;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.client.AiScholarClient;
import com.seapp.client.AiScholarClient.BenchmarkChoice;
import com.seapp.dto.LiteratureSearchRequest;
import com.seapp.dto.BenchmarkBaseline;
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
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.RestClientException;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;
import jakarta.annotation.PreDestroy;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;

import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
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
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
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
    private final Map<UUID, CompletableFuture<LiteratureSearchResponse>> progressiveInFlight = new ConcurrentHashMap<>();
    private final Map<UUID, List<BenchmarkChoice>> benchmarkChoices = Collections.synchronizedMap(
            new LinkedHashMap<>(16, 0.75f, true) {
                @Override
                protected boolean removeEldestEntry(Map.Entry<UUID, List<BenchmarkChoice>> eldest) {
                    return size() > 128;
                }
            });
    private final ThreadPoolExecutor progressiveWorkers = new ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(32), Thread.ofPlatform().name("papers-search-", 0).factory());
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

    public List<BenchmarkChoice> findBenchmarks(UUID userId, UUID projectId) {
        var plan = Objects.requireNonNull(tx.execute(status -> explorerPlan(userId, projectId)));
        try {
            var found = aiScholarClient.discoverBenchmarks(plan.query(), plan.project().getOriginalIdea(),
                    profileFields(plan.profile()), profilePublicationCutoff(plan.profile()));
            var choices = found == null ? List.<BenchmarkChoice>of() : found.stream().filter(choice ->
                    choice != null && choice.query() != null && !choice.query().isBlank()
                            && choice.plan() != null && choice.plan().get("name") instanceof String name
                            && !name.isBlank()).toList();
            benchmarkChoices.put(plan.profile().getId(), choices);
            return choices;
        } catch (RestClientException unavailable) {
            throw new AiServiceException("Chưa tìm được benchmark. Vui lòng thử lại.", unavailable);
        }
    }

    public LiteratureSearchResponse startBenchmark(UUID userId, UUID projectId, BenchmarkChoice requested) {
        record Start(SearchPlan plan, BenchmarkChoice choice, LiteratureSearchResponse saved) { }
        var start = Objects.requireNonNull(tx.execute(status -> {
            var plan = explorerPlan(userId, projectId);
            // Run the original AI choice for this confirmed profile, never a browser-supplied rewrite.
            var choice = benchmarkChoices.getOrDefault(plan.profile().getId(), List.of()).stream()
                    .filter(option -> option.equals(requested)).findFirst()
                    .orElseThrow(() -> new ApiException(ErrorCode.CONFLICT,
                            "Hãy tìm benchmark lại từ hồ sơ đã xác nhận trước khi chọn.", HttpStatus.CONFLICT));
            var search = newSearch(plan, false);
            search.setQueryText((String) choice.plan().get("name"));
            search.setBenchmarkSearch(true);
            search.setBenchmarkBaselines(List.of());
            return new Start(plan, choice, response(search));
        }));
        try {
            progressiveWorkers.execute(() -> runSelectedBenchmark(userId, start.plan(), start.saved().id(), start.choice()));
        } catch (RejectedExecutionException rejected) {
            markProgressiveFailed(start.saved().id(), "Các lượt tìm bài đang bận. Vui lòng thử lại.");
            throw new ApiException(ErrorCode.CONFLICT, "Các lượt tìm bài đang bận. Vui lòng thử lại.",
                    HttpStatus.SERVICE_UNAVAILABLE);
        }
        return start.saved();
    }

    private SearchPlan explorerPlan(UUID userId, UUID projectId) {
        var project = projectAccess.requireOwned(userId, projectId);
        var profile = profileRepository.findFirstByProjectIdAndClarificationStatusOrderByVersionDesc(
                        projectId, ClarificationStatus.CLARIFIED)
                .orElseThrow(() -> new ApiException(ErrorCode.CONFLICT,
                        "Cần xác nhận hồ sơ trong Understand trước khi tìm benchmark.", HttpStatus.CONFLICT));
        var profileQuery = buildQueryFromProfile(profile);
        String query = profileQuery == null ? project.getOriginalIdea() : profileQuery;
        var request = new LiteratureSearchRequest(query, profile.getId(), null, null, SEMANTIC_SCHOLAR);
        return new SearchPlan(project, request, SEMANTIC_SCHOLAR, query, profile, true, null);
    }

    private Map<?, ?> profileFields(ProblemProfile profile) {
        return profile.getProfileData() != null && profile.getProfileData().get("fields") instanceof Map<?, ?> fields
                ? fields : Map.of();
    }

    private void runSelectedBenchmark(UUID userId, SearchPlan plan, UUID searchId, BenchmarkChoice choice) {
        try {
            var stages = aiScholarClient.streamBenchmarkSearch(plan.query(), plan.project().getOriginalIdea(),
                    profileFields(plan.profile()), null, profilePublicationCutoff(plan.profile()), 20, searchId, choice, json,
                    update -> saveProgressiveSnapshot(userId, plan, searchId, new Lookup(update, List.of(), null), false));
            saveProgressiveSnapshot(userId, plan, searchId, new Lookup(stages, List.of(), null), true);
        } catch (RuntimeException failure) {
            markProgressiveFailed(searchId, "Tìm bài bị gián đoạn. Kết quả đã tìm vẫn được lưu.");
        }
    }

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
                        .orElseThrow(() -> new ResourceNotFoundException("No problem profile was found for this project."));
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

    public LiteratureSearchResponse firstAutomaticResults(UUID userId, UUID projectId) {
        tx.executeWithoutResult(status -> projectAccess.requireOwned(userId, projectId));
        try {
            return scheduleProgressiveSearch(userId, projectId).join();
        } catch (CompletionException ex) {
            if (ex.getCause() instanceof RuntimeException failure) throw failure;
            throw ex;
        }
    }

    private CompletableFuture<LiteratureSearchResponse> scheduleProgressiveSearch(UUID userId, UUID projectId) {
        var ready = new CompletableFuture<LiteratureSearchResponse>();
        var existing = progressiveInFlight.putIfAbsent(projectId, ready);
        if (existing != null) return existing;
        try {
            progressiveWorkers.execute(() -> {
                try {
                    runProgressiveSearch(userId, projectId, ready);
                } catch (RuntimeException failure) {
                    ready.completeExceptionally(failure);
                } finally {
                    progressiveInFlight.remove(projectId, ready);
                }
            });
        } catch (RejectedExecutionException rejected) {
            progressiveInFlight.remove(projectId, ready);
            ready.completeExceptionally(new ApiException(ErrorCode.CONFLICT,
                    "Các lượt tìm bài đang bận. Vui lòng thử lại.", HttpStatus.SERVICE_UNAVAILABLE));
        }
        return ready;
    }

    @PreDestroy
    void stopProgressiveSearches() {
        progressiveWorkers.shutdownNow();
    }

    private void runProgressiveSearch(UUID userId, UUID projectId, CompletableFuture<LiteratureSearchResponse> ready) {
        record Start(SearchPlan plan, LiteratureSearchResponse saved) {}
        var start = Objects.requireNonNull(tx.execute(status -> {
            var project = projectAccess.requireOwned(userId, projectId);
            entityManager.refresh(project, LockModeType.PESSIMISTIC_WRITE);
            var saved = searchRepository.findByProjectIdAndAfterClarificationTrue(projectId).orElse(null);
            if (saved != null && saved.getStatus() == SearchStatus.COMPLETED) return new Start(null, response(saved));
            var plan = automaticPlan(userId, projectId);
            if (saved != null && !Objects.equals(saved.getProblemProfile().getId(), plan.profile().getId())) {
                throw new ApiException(ErrorCode.CONFLICT, "Hồ sơ đã thay đổi trong lúc tìm bài.", HttpStatus.CONFLICT);
            }
            if (saved == null) saved = newSearch(plan, true);
            saved.setStatus(SearchStatus.RUNNING);
            saved.setBenchmarkSearch(true);
            saved.setCompletedAt(null);
            saved.setErrorMessage(null);
            if (saved.getBenchmarkBaselines() == null) saved.setBenchmarkBaselines(List.of());
            return new Start(plan, response(searchRepository.save(saved)));
        }));
        var search = start.saved();
        if (start.plan() == null) {
            ready.complete(search);
            return;
        }
        var plan = start.plan();
        if (!search.results().isEmpty()) ready.complete(search);
        try {
            var profileData = plan.profile().getProfileData();
            var stages = profileData != null && profileData.get("fields") instanceof Map<?, ?> fields
                    ? aiScholarClient.streamBenchmarkSearch(plan.query(), plan.project().getOriginalIdea(), fields,
                            plan.request().fromPublicationDate(), profilePublicationCutoff(plan.profile()), 20,
                            plan.benchmarkRunId(), json, update -> {
                                var saved = saveProgressiveSnapshot(userId, plan, search.id(),
                                        new Lookup(update, List.of(), plan.request().fromPublicationDate()), false);
                                if (!saved.results().isEmpty() || (saved.benchmarkBaselines() != null
                                        && !saved.benchmarkBaselines().isEmpty())) ready.complete(saved);
                            })
                    : null;
            var saved = saveProgressiveSnapshot(userId, plan, search.id(), fetch(plan, stages, false), true);
            ready.complete(saved);
        } catch (RuntimeException failure) {
            markProgressiveFailed(search.id(), "Tìm bài bị gián đoạn. Có thể tiếp tục từ kết quả đã lưu.");
            throw new AiServiceException("Tìm bài bị gián đoạn. Có thể thử lại.", failure);
        }
    }

    private void markProgressiveFailed(UUID id, String message) {
        tx.executeWithoutResult(status -> searchRepository.findById(id)
                .filter(saved -> saved.getStatus() == SearchStatus.RUNNING).ifPresent(saved -> {
                    saved.setStatus(SearchStatus.FAILED);
                    saved.setCompletedAt(Instant.now());
                    saved.setErrorMessage(message);
                }));
    }

    private LiteratureSearchResponse saveProgressiveSnapshot(UUID userId, SearchPlan plan, UUID searchId,
                                                              Lookup loaded, boolean complete) {
        return tx.execute(status -> {
            var projectId = plan.project().getId();
            var project = projectAccess.requireOwned(userId, projectId);
            entityManager.refresh(project, LockModeType.PESSIMISTIC_WRITE);
            var search = searchRepository.findById(searchId).orElseThrow();
            if (search.isAfterClarification()
                    && !Objects.equals(project.getAutomaticLiteratureProfileId(), plan.profile().getId())) {
                throw new ApiException(ErrorCode.CONFLICT, "Hồ sơ đã thay đổi trong lúc tìm bài.", HttpStatus.CONFLICT);
            }
            if (search.getStatus() == SearchStatus.COMPLETED) return response(search);
            applyLookup(search, loaded);
            var saved = response(search);
            search.setResultCount(saved.resultCount());
            if (complete) {
                if (search.isAfterClarification()) {
                    for (var item : saved.results()) paperService.linkPaper(userId, projectId, item.paper().id());
                }
                search.setStatus(SearchStatus.COMPLETED);
                search.setCompletedAt(Instant.now());
                return response(search);
            }
            return saved;
        });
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
                throw new ApiException(ErrorCode.CONFLICT, "The problem profile changed while papers were being searched.", HttpStatus.CONFLICT);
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
            throw new ApiException(ErrorCode.CONFLICT, "Confirm the problem profile and move to Find papers first.", HttpStatus.CONFLICT);
        }
        var profile = profileRepository.findByIdAndProjectId(project.getAutomaticLiteratureProfileId(), projectId)
                .filter(p -> p.getClarificationStatus() == ClarificationStatus.CLARIFIED)
                .orElseThrow(() -> new ApiException(ErrorCode.CONFLICT, "No confirmed problem profile was found.", HttpStatus.CONFLICT));
        // Clarification mirrors its initialSearchQuery verbatim in the profile's keywords field.
        Object keywords = profile.getProfileData() == null ? null : profile.getProfileData().get("keywords");
        String query = keywords instanceof String value && !value.isBlank() ? value : project.getOriginalIdea();
        var request = new LiteratureSearchRequest(query, null, null, null, SEMANTIC_SCHOLAR);
        return new SearchPlan(project, request, SEMANTIC_SCHOLAR, query, profile, true, profile.getId());
    }

    private Lookup fetch(SearchPlan plan) {
        return fetch(plan, null, true);
    }

    private Lookup fetch(SearchPlan plan, AiScholarClient.BenchmarkResults snapshot, boolean legacyBenchmark) {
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
        var staged = plan.benchmark() && legacyBenchmark ? tryBenchmark(plan, explicitCutoff, confirmedCutoff, limit) : snapshot;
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
            throw new AiServiceException(sourceFailure(unavailable), unavailable);
        }
    }

    static final String SOURCE_BUSY = "The paper source is limiting requests. Please try again in a few minutes.";
    static final String SOURCE_UNAVAILABLE = "The paper source is not responding right now. Please try again later.";
    static final String RESULTS_NOT_SAVED = "The search results could not be saved. Please try again later.";

    /** The AI search route answers 503 only when the source keeps rate-limiting it after its own retries. */
    static String sourceFailure(Exception failure) {
        return failure instanceof HttpServerErrorException e && e.getStatusCode().value() == 503
                ? SOURCE_BUSY : SOURCE_UNAVAILABLE;
    }

    private LiteratureSearch newSearch(SearchPlan plan, boolean afterClarification) {
        LiteratureSearch search = new LiteratureSearch();
        search.setProject(plan.project());
        search.setAfterClarification(afterClarification);
        if (plan.profile() != null) search.setProblemProfile(plan.profile());
        search.setProvider(plan.provider());
        search.setQueryText(plan.query());
        if ("openalex".equals(plan.provider()) && plan.request().benchmarkName() != null
                && !plan.request().benchmarkName().isBlank()) {
            search.setBenchmarkName(plan.request().benchmarkName().strip());
        }
        search.setStatus(SearchStatus.RUNNING);
        search.setStartedAt(Instant.now());
        return searchRepository.save(search);
    }

    private List<SearchResultItem> applyLookup(LiteratureSearch search, Lookup loaded) {
        var staged = loaded.stages();
        if (staged != null && staged.sota() != null && !staged.sota().isEmpty()) {
            search.setBenchmarkSota(staged.sota());
        }
        if (staged != null && staged.baselines() != null) {
            mergeBaselines(search, staged.baselines());
            if (!staged.baselines().isEmpty()) search.setBenchmarkSearch(true);
        }
        if (staged != null && staged.candidates() != null && !staged.candidates().isEmpty()) {
            search.setBenchmarkSearch(true);
            return persistStages(search, staged, loaded.cutoff());
        }
        if (loaded.papers().isEmpty() || search.getResultCount() > 0) return List.of();
        var results = new ArrayList<SearchResultItem>();
        var seen = new LinkedHashSet<UUID>();
        for (PaperMetadata meta : loaded.papers()) {
            Paper paper = storePaper(meta, loaded.cutoff());
            if (paper == null || !seen.add(paper.getId())) continue;
            var result = newResult(search, paper, meta);
            result.setRankPosition(results.size() + 1);
            resultRepository.save(result);
            results.add(item(result, View.RANKED));
        }
        return results;
    }

    private void mergeBaselines(LiteratureSearch search, List<BenchmarkBaseline> incoming) {
        record Group(String benchmark, String task) {}
        var groups = new LinkedHashMap<Group, LinkedHashSet<BenchmarkBaseline.Measurement>>();
        if (search.getBenchmarkBaselines() != null) {
            for (var group : search.getBenchmarkBaselines()) {
                groups.computeIfAbsent(new Group(group.benchmark(), group.task()), key -> new LinkedHashSet<>())
                        .addAll(group.results());
            }
        }
        for (var group : incoming) {
            groups.computeIfAbsent(new Group(group.benchmark(), group.task()), key -> new LinkedHashSet<>())
                    .addAll(group.results());
        }
        search.setBenchmarkBaselines(groups.entrySet().stream()
                .map(entry -> new BenchmarkBaseline(entry.getKey().benchmark(), entry.getKey().task(),
                        List.copyOf(entry.getValue()))).toList());
    }

    private LiteratureSearchResponse persist(SearchPlan plan, Lookup loaded, boolean afterClarification) {
        var search = newSearch(plan, afterClarification);
        List<SearchResultItem> results = new ArrayList<>();
        try {
            results = applyLookup(search, loaded);
            search.setStatus(SearchStatus.COMPLETED);
            search.setResultCount(results.size());
        } catch (Exception e) {
            search.setStatus(SearchStatus.FAILED);
            search.setErrorMessage(e.getClass().getName() + ": " + e.getMessage());
        }
        search.setCompletedAt(Instant.now());
        searchRepository.save(search);

        if (search.getStatus() == SearchStatus.FAILED) {
            // Details stay in the stored search record; the client only learns the results were not saved.
            throw new AiServiceException(RESULTS_NOT_SAVED, null);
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
        var existing = new HashMap<UUID, LiteratureSearchResult>();
        for (var row : resultRepository.findBySearchId(search.getId())) existing.put(row.getPaper().getId(), row);
        var bySource = new HashMap<String, LiteratureSearchResult>();
        for (PaperMetadata meta : staged.candidates()) {
            if (meta.externalId() == null || bySource.containsKey(meta.externalId())) continue;
            Paper paper = storePaper(meta, cutoff);
            if (paper == null) continue;
            var row = byPaper.get(paper.getId());
            if (row == null) {
                row = existing.get(paper.getId());
                if (row == null) row = newResult(search, paper, meta);
                row.setCitationCount(meta.citationCount());
                row.setScreenedPosition(byPaper.size() + 1);
                row.setRawResult(meta.metadataJson());
                byPaper.put(paper.getId(), row);
            }
            bySource.put(meta.externalId(), row);
        }
        if (staged.ranked() != null && !staged.ranked().isEmpty()) {
            for (var row : existing.values()) row.setRankPosition(null);
        }
        if (staged.verified() != null && !staged.verified().isEmpty()) {
            for (var row : existing.values()) row.setVerifiedPosition(null);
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
        var searches = searchRepository.findByProjectIdOrderByCreatedAtDesc(projectId);
        if (searches.stream().anyMatch(search -> search.isAfterClarification() && search.getStatus() == SearchStatus.RUNNING)) {
            scheduleProgressiveSearch(userId, projectId);
        }
        return searches.stream()
                .map(this::toSummary)
                .toList();
    }

    private LiteratureSearchSummary toSummary(LiteratureSearch search) {
        var benchmarks = new LinkedHashSet<String>();
        if (search.getBenchmarkName() != null) benchmarks.add(search.getBenchmarkName());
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
                search.isAfterClarification(),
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
