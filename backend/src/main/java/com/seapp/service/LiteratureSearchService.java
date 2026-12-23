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
import com.seapp.dto.SearchExecution;
import com.seapp.dto.SearchResultItem;
import com.seapp.entity.LiteratureSearch;
import com.seapp.entity.LiteratureSearchResult;
import com.seapp.entity.Paper;
import com.seapp.entity.ProblemProfile;
import com.seapp.entity.ResearchProject;
import com.seapp.enums.SearchStatus;
import com.seapp.enums.SearchPurpose;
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
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Consumer;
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
        return search(userId, projectId, req, null);
    }

    public LiteratureSearchResponse search(UUID userId, UUID projectId, LiteratureSearchRequest req,
                                           Consumer<String> progress) {
        var plan = Objects.requireNonNull(tx.execute(status -> planSearch(userId, projectId, req)));
        var loaded = fetch(plan, progress);
        return requireSearchSuccess(tx.execute(status -> persist(plan, loaded, false)));
    }

    private record SearchPlan(ResearchProject project, LiteratureSearchRequest request, String provider, String query,
                              ProblemProfile profile, boolean scopeSearch, ProfileQueries plannedQueries) { }

    private record Lookup(SearchExecution execution, LocalDate cutoff) {}

    private record ProfileQueries(List<String> queries, boolean titleLookup, boolean independent) {}

    private SearchPlan planSearch(UUID userId, UUID projectId, LiteratureSearchRequest req) {
        ResearchProject project = projectAccess.requireOwned(userId, projectId);

        String provider = (req.provider() == null || req.provider().isBlank())
                ? SEMANTIC_SCHOLAR : req.provider().strip().toLowerCase(Locale.ROOT);

        String query = (req.query() != null && !req.query().isBlank()) ? req.query().trim() : null;
        boolean profileSearch = query == null;
        List<String> explicitQueries = parseQuerySet(query);
        if (!explicitQueries.isEmpty()) provider = SEMANTIC_SCHOLAR;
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
        boolean scopeSearch = (profileSearch || !explicitQueries.isEmpty()) && SEMANTIC_SCHOLAR.equals(provider)
                && !Boolean.TRUE.equals(req.newest()) && !Boolean.TRUE.equals(req.mostCited())
                && req.minCitations() == null && (req.page() == null || req.page() == 1);
        if (profileSearch && !scopeSearch && profileQueries(profile).queries().size() > 1) {
            throw new IllegalArgumentException("Choose one query to use a specific source, page or search order.");
        }
        if (!explicitQueries.isEmpty() && (!scopeSearch || req.benchmarkName() != null)) {
            throw new IllegalArgumentException("A query set supports the default literature search only.");
        }
        ProfileQueries profilePlan = profileQueries(profile);
        ProfileQueries planned = explicitQueries.isEmpty() || explicitQueries.equals(profilePlan.queries())
                ? profilePlan : new ProfileQueries(explicitQueries, false, false);
        if (scopeSearch && planned.queries().size() > 1) query = formatQuerySet(planned.queries());
        return new SearchPlan(project, req, provider, query, profile, scopeSearch, planned);
    }

    public LiteratureSearchResponse searchAfterClarification(UUID userId, UUID projectId) {
        return searchAfterClarification(userId, projectId, null);
    }

    public LiteratureSearchResponse searchAfterClarification(UUID userId, UUID projectId,
                                                               Consumer<String> progress) {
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
            var result = runAutomaticSearch(userId, projectId, progress);
            work.complete(result);
            return result;
        } catch (RuntimeException | Error failure) {
            work.completeExceptionally(failure);
            throw failure;
        } finally {
            automaticInFlight.remove(projectId, work);
        }
    }

    private LiteratureSearchResponse runAutomaticSearch(UUID userId, UUID projectId,
                                                         Consumer<String> progress) {
        var existing = tx.execute(status -> searchRepository.findByProjectIdAndAfterClarificationTrue(projectId)
                .filter(search -> search.getStatus() == SearchStatus.COMPLETED).map(this::response).orElse(null));
        if (existing != null) return existing;
        var plan = Objects.requireNonNull(tx.execute(status -> automaticPlan(userId, projectId)));
        var loaded = fetch(plan, progress);
        var response = tx.execute(status -> {
            var project = projectAccess.requireOwned(userId, projectId);
            // Only serialize persistence. Network calls can take minutes.
            entityManager.refresh(project, LockModeType.PESSIMISTIC_WRITE);
            var saved = searchRepository.findByProjectIdAndAfterClarificationTrue(projectId);
            if (saved.isPresent() && saved.get().getStatus() == SearchStatus.COMPLETED) return response(saved.get());
            if (!Objects.equals(project.getAutomaticLiteratureProfileId(), plan.profile().getId())) {
                throw new ApiException(ErrorCode.CONFLICT, "Hồ sơ đã thay đổi trong lúc tìm bài.", HttpStatus.CONFLICT);
            }
            var result = saved.map(search -> {
                search.setQueryText(plan.query());
                completeSearch(search, loaded);
                return response(search);
            }).orElseGet(() -> persist(new SearchPlan(project, plan.request(), plan.provider(), plan.query(),
                    plan.profile(), true, plan.plannedQueries()), loaded, true));
            for (var item : result.results()) paperService.linkPaper(userId, projectId, item.paper().id());
            return result;
        });
        return requireSearchSuccess(response);
    }

    private SearchPlan automaticPlan(UUID userId, UUID projectId) {
        var project = projectAccess.requireOwned(userId, projectId);
        if (project.getAutomaticLiteratureProfileId() == null) {
            throw new ApiException(ErrorCode.CONFLICT, "Cần xác nhận hồ sơ và chuyển sang bước tìm bài.", HttpStatus.CONFLICT);
        }
        var profile = profileRepository.findByIdAndProjectId(project.getAutomaticLiteratureProfileId(), projectId)
                .filter(p -> p.getClarificationStatus() == ClarificationStatus.CLARIFIED)
                .orElseThrow(() -> new ApiException(ErrorCode.CONFLICT, "Không tìm thấy hồ sơ đã xác nhận.", HttpStatus.CONFLICT));
        String query = buildQueryFromProfile(profile);
        if (query == null) {
            throw new ApiException(ErrorCode.CONFLICT, "Hồ sơ chưa có câu tìm bài hợp lệ.", HttpStatus.CONFLICT);
        }
        var planned = profileQueries(profile);
        if (planned.queries().size() > 1) query = formatQuerySet(planned.queries());
        var request = new LiteratureSearchRequest(query, null, 20, null, SEMANTIC_SCHOLAR);
        return new SearchPlan(project, request, SEMANTIC_SCHOLAR, query, profile, true, planned);
    }

    private Lookup fetch(SearchPlan plan, Consumer<String> progress) {
        var req = plan.request();
        int perPage = req.perPage() == null ? 0 : req.perPage();
        int page = req.page() == null ? 1 : req.page();
        boolean newest = Boolean.TRUE.equals(req.newest());
        boolean mostCited = Boolean.TRUE.equals(req.mostCited());
        LocalDate explicitCutoff = req.fromPublicationDate();
        LocalDate cutoff = explicitCutoff;
        LocalDate confirmedCutoff = profilePublicationCutoff(plan.profile());
        if (confirmedCutoff != null && (cutoff == null || confirmedCutoff.isAfter(cutoff))) cutoff = confirmedCutoff;
        if (cutoff != null && cutoff.isAfter(LocalDate.now())) {
            return new Lookup(new SearchExecution(List.of(), List.of(), false), cutoff);
        }
        try {
            SearchExecution execution;
            if (plan.scopeSearch() && (!plan.plannedQueries().queries().isEmpty()
                    || (plan.profile() != null && plan.profile().getProfileData() != null
                    && plan.profile().getProfileData().get("fields") instanceof Map<?, ?>))) {
                int limit = perPage > 0 ? Math.min(20, perPage) : 20;
                var planned = plan.plannedQueries();
                var queries = planned.queries().isEmpty() ? List.of(plan.query()) : planned.queries();
                execution = aiScholarClient.searchProfile(queries, planned.titleLookup(),
                        planned.independent(), cutoff, limit, progress);
            } else {
                execution = cutoff == null && !newest && !mostCited && req.minCitations() == null
                        ? aiScholarClient.search(plan.provider(), plan.query(), perPage, page)
                        : aiScholarClient.search(plan.provider(), plan.query(), perPage, page, cutoff, newest, mostCited, req.minCitations());
            }
            if (execution == null || execution.papers() == null) {
                throw new RestClientException("Empty paper search response");
            }
            return new Lookup(execution, cutoff);
        } catch (Exception unavailable) {
            throw new AiServiceException("Search failed: the literature source is unavailable, please try again later", unavailable);
        }
    }

    private LiteratureSearch newSearch(SearchPlan plan, boolean afterClarification) {
        LiteratureSearch search = new LiteratureSearch();
        search.setProject(plan.project());
        search.setAfterClarification(afterClarification);
        if (plan.profile() != null) search.setProblemProfile(plan.profile());
        search.setProvider(plan.provider());
        search.setQueryText(plan.query());
        if ("openalex".equals(plan.provider()) && plan.request().benchmarkName() != null) {
            search.setBenchmarkName(plan.request().benchmarkName().strip());
        }
        search.setStatus(SearchStatus.RUNNING);
        search.setStartedAt(Instant.now());
        return search;
    }

    private List<SearchResultItem> applyLookup(LiteratureSearch search, Lookup loaded) {
        if (search.getResultCount() > 0) return List.of();
        var results = new ArrayList<SearchResultItem>();
        var seen = new LinkedHashSet<UUID>();
        for (PaperMetadata meta : loaded.execution().papers()) {
            Paper paper = storePaper(meta, loaded.cutoff());
            if (paper == null || !seen.add(paper.getId())) continue;
            var result = newResult(search, paper, meta);
            int position = results.size() + 1;
            result.setRankPosition(position);
            resultRepository.save(result);
            results.add(item(result, View.RANKED));
        }
        return results;
    }

    private LiteratureSearchResponse persist(SearchPlan plan, Lookup loaded, boolean afterClarification) {
        var search = searchRepository.save(newSearch(plan, afterClarification));
        List<SearchResultItem> results = completeSearch(search, loaded);
        searchRepository.save(search);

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
                search.getBenchmarkBaselines(),
                null,
                search.getLeaderboardEntries(),
                search.getQueryAttempts()
        );
    }

    private List<SearchResultItem> completeSearch(LiteratureSearch search, Lookup loaded) {
        var attempts = loaded.execution().attempts();
        if (search.getQueryAttempts() != null && attempts != null) {
            var previous = new ArrayList<>(search.getQueryAttempts());
            previous.addAll(attempts);
            attempts = List.copyOf(previous);
        }
        search.setQueryAttempts(attempts);
        search.setCompletedAt(Instant.now());
        if (loaded.execution().failed()) {
            search.setStatus(SearchStatus.FAILED);
            search.setErrorMessage("The literature source is unavailable.");
            return List.of();
        }
        var results = applyLookup(search, loaded);
        if (search.getResultCount() == 0) search.setResultCount(results.size());
        search.setStatus(SearchStatus.COMPLETED);
        search.setErrorMessage(null);
        return results;
    }

    private LiteratureSearchResponse requireSearchSuccess(LiteratureSearchResponse response) {
        if (response.status() == SearchStatus.FAILED) {
            throw new AiServiceException("Search failed: the literature source is unavailable, please try again later", null);
        }
        return response;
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

    @Transactional(readOnly = true)
    public List<LiteratureSearchSummary> listByProject(UUID userId, UUID projectId) {
        projectAccess.requireOwned(userId, projectId);
        var searches = searchRepository.findByProjectIdOrderByCreatedAtDesc(projectId);
        return searches.stream()
                .map(this::toSummary)
                .toList();
    }

    private LiteratureSearchSummary toSummary(LiteratureSearch search) {
        var benchmarks = new LinkedHashSet<String>();
        boolean evidenceSearch = search.getSearchPurpose() == SearchPurpose.EVIDENCE_SEARCH && search.isBenchmarkSearch();
        boolean pdfScreened = evidenceSearch && SEMANTIC_SCHOLAR.equals(search.getProvider());
        if (evidenceSearch) benchmarks.add(search.getQueryText());
        if (search.getBenchmarkName() != null && !search.getBenchmarkName().isBlank()) {
            benchmarks.add(search.getBenchmarkName());
        }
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
                benchmarks.stream().toList(),
                pdfScreened,
                search.getQueryAttempts()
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
                search.getBenchmarkBaselines(),
                null,
                search.getLeaderboardEntries(),
                search.getQueryAttempts()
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
        String pdfFailure = null;
        SearchResultItem.PdfEvidence pdfEvidence = null;
        SearchResultItem.LeaderboardEvidence leaderboardEvidence = null;
        if (row.getRawResult() != null) {
            try {
                var metadata = json.readTree(row.getRawResult());
                if (metadata.isTextual()) metadata = json.readTree(metadata.asText());
                fullTextSource = metadata.path("m3FullTextSource").asString(null);
                pdfFailure = metadata.path("m3PdfFailure").asString(null);
                var proof = metadata.path("m3PdfEvidence");
                if (proof.isObject()) {
                    pdfEvidence = new SearchResultItem.PdfEvidence(proof.path("excerpt").asString(),
                            proof.path("url").asString(), proof.path("page").isInt() ? proof.path("page").asInt() : null);
                }
                var leaderboard = metadata.path("m3LeaderboardEvidence");
                if (leaderboard.isObject()) {
                    leaderboardEvidence = new SearchResultItem.LeaderboardEvidence(leaderboard.path("entry").asString(),
                            leaderboard.path("paperUrl").asString(), leaderboard.path("sourceUrl").asString(),
                            leaderboard.path("relation").asString(null));
                }
            } catch (JacksonException malformedLegacyResult) {
                // Historical searches can be displayed without a full-text status.
            }
        }
        return new SearchResultItem(paperService.toDto(row.getPaper()), row.getRelevanceScore(),
                position(row, view), row.getCitationCount(), fullTextSource, pdfEvidence, pdfFailure, leaderboardEvidence);
    }

    private static final Pattern QUERY_SET_START = Pattern.compile("^Q\\d+\\s*\"", Pattern.CASE_INSENSITIVE);
    private static final Pattern QUERY_SET_ENTRY = Pattern.compile(
            "\\G\\s*Q([1-3])\\s*(\"(?:[^\"\\\\]|\\\\.)*\")\\s*", Pattern.CASE_INSENSITIVE);

    private List<String> parseQuerySet(String text) {
        if (text == null || !QUERY_SET_START.matcher(text).find()) return List.of();
        var queries = new ArrayList<String>();
        var matcher = QUERY_SET_ENTRY.matcher(text);
        int consumed = 0;
        while (matcher.find()) {
            if (Integer.parseInt(matcher.group(1)) != queries.size() + 1) break;
            String query;
            try {
                query = json.readValue(matcher.group(2), String.class).strip();
            } catch (JacksonException invalid) {
                throw new IllegalArgumentException("Invalid quoted search query.", invalid);
            }
            if (query.isBlank() || query.length() > 500
                    || queries.stream().anyMatch(query::equalsIgnoreCase)) break;
            queries.add(query);
            consumed = matcher.end();
        }
        if (queries.isEmpty() || consumed != text.length()) {
            throw new IllegalArgumentException("Use unique quoted queries numbered Q1, Q2, Q3 (up to 500 characters each).");
        }
        return queries;
    }

    private String formatQuerySet(List<String> queries) {
        var text = new StringBuilder();
        for (int i = 0; i < queries.size(); i++) {
            if (i > 0) text.append("\n");
            text.append("Q").append(i + 1).append(" ").append(json.writeValueAsString(queries.get(i)));
        }
        return text.toString();
    }

    private String buildQueryFromProfile(ProblemProfile profile) {
        if (profile == null || profile.getProfileData() == null) return null;
        var planned = profileQueries(profile);
        if (!planned.queries().isEmpty()) return planned.queries().getFirst();
        var data = profile.getProfileData();
        if (data.get("search_keywords") instanceof Map<?, ?> groups && groups.containsKey("queries")) return null;
        Object keywords = data.get("keywords");
        if (!"STALE".equals(data.get("keyword_state")) && keywords instanceof String query && !query.isBlank()) {
            return query.strip();
        }
        return data.get("topic") instanceof String topic && !topic.isBlank() ? topic.strip() : null;
    }

    private ProfileQueries profileQueries(ProblemProfile profile) {
        if (profile != null && profile.getProfileData() != null
                && profile.getProfileData().get("search_keywords") instanceof Map<?, ?> groups
                && groups.get("queries") instanceof List<?> values) {
            var queries = values.stream().filter(String.class::isInstance).map(String.class::cast)
                    .filter(query -> !query.isBlank()).toList();
            return new ProfileQueries(queries, Boolean.TRUE.equals(groups.get("title_lookup")),
                    Boolean.TRUE.equals(groups.get("independent")));
        }
        return new ProfileQueries(List.of(), false, false);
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
