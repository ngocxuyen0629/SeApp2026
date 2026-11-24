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
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import jakarta.persistence.PersistenceContext;

import java.time.Instant;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

@Service
public class LiteratureSearchService {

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

        String provider = (req.provider() == null || req.provider().isBlank())
                ? "openalex" : req.provider().strip().toLowerCase(Locale.ROOT);

        String query = (req.query() != null && !req.query().isBlank()) ? req.query().trim() : null;
        ProblemProfile profile = req.problemProfileId() == null
                ? profileRepository.findFirstByProjectIdAndClarificationStatusOrderByVersionDesc(
                        projectId, ClarificationStatus.CLARIFIED).orElse(null)
                : profileRepository.findByIdAndProjectId(req.problemProfileId(), projectId)
                        .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy hồ sơ của dự án."));
        if (query == null) {
            ProblemProfile queryProfile = req.problemProfileId() == null
                    ? profileRepository.findByProjectIdOrderByVersionDesc(projectId).stream().findFirst().orElse(null)
                    : profile;
            query = buildQueryFromProfile(queryProfile);
            if (query == null || query.isBlank()) {
                throw new IllegalArgumentException("Query is required (no problem profile found)");
            }
            if (profile == null) profile = queryProfile;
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
        var profile = profileRepository.findByIdAndProjectId(project.getAutomaticLiteratureProfileId(), projectId)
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
            LocalDate cutoff = req.fromPublicationDate();
            LocalDate confirmedCutoff = profilePublicationCutoff(profile);
            if (confirmedCutoff != null && (cutoff == null || confirmedCutoff.isAfter(cutoff))) {
                cutoff = confirmedCutoff;
            }
            // OpenAlex supports date filtering at the source. The year check also covers providers without it.
            LocalDate providerCutoff = "openalex".equals(provider) ? cutoff : req.fromPublicationDate();
            List<PaperMetadata> metaList = List.of();
            if (cutoff == null || !cutoff.isAfter(LocalDate.now())) {
                metaList = providerCutoff == null && !newest && !mostCited && req.minCitations() == null
                        ? aiScholarClient.search(provider, query, perPage, page)
                        : aiScholarClient.search(provider, query, perPage, page, providerCutoff, newest, mostCited, req.minCitations());
            }
            int rank = 1;
            for (PaperMetadata meta : metaList) {
                if (cutoff != null && (meta.publicationYear() == null || meta.publicationYear() < cutoff.getYear())) continue;
                Paper paper = paperService.upsertFromMetadata(meta);
                if (cutoff != null && paper.getPublicationYear() != null && paper.getPublicationYear() < cutoff.getYear()) continue;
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
