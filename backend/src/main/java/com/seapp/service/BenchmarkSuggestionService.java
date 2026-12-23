package com.seapp.service;

import java.net.URI;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Consumer;

import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;

import com.seapp.client.AiScholarClient;
import com.seapp.dto.paper.BenchmarkSuggestionDto;
import com.seapp.dto.paper.BenchmarkSuggestionDto.Candidate;
import com.seapp.dto.paper.BenchmarkSuggestionDto.Item;
import com.seapp.dto.paper.BenchmarkSuggestionDto.Quote;
import com.seapp.dto.paper.BenchmarkSuggestionDto.Verified;
import com.seapp.entity.ProjectBenchmarkSuggestions;
import com.seapp.enums.ClarificationStatus;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProblemProfileRepository;
import com.seapp.repository.ProjectBenchmarkSuggestionsRepository;

import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;

@Service
@RequiredArgsConstructor
public class BenchmarkSuggestionService {
    private final ProjectAccessService projectAccess;
    private final ProblemProfileRepository profiles;
    private final ProjectBenchmarkSuggestionsRepository suggestions;
    private final AiScholarClient ai;
    private final EntityManager entityManager;
    private final TransactionTemplate tx;

    public BenchmarkSuggestionDto get(UUID userId, UUID projectId) {
        return tx.execute(status -> {
            projectAccess.requireOwned(userId, projectId);
            var profile = confirmedProfile(projectId);
            var state = suggestions.findById(projectId).orElseGet(() -> new ProjectBenchmarkSuggestions(projectId));
            return response(state, profile);
        });
    }

    public BenchmarkSuggestionDto discover(UUID userId, UUID projectId) {
        return discover(userId, projectId, null);
    }

    public BenchmarkSuggestionDto discover(UUID userId, UUID projectId, Consumer<String> progress) {
        UUID discoveryId = UUID.randomUUID();
        ProfileSnapshot requestedProfile = tx.execute(status -> {
            lockProject(userId, projectId);
            var profile = requireProfile(projectId);
            var state = suggestions.findById(projectId).orElseGet(() -> new ProjectBenchmarkSuggestions(projectId));
            state.setDiscoveryId(discoveryId);
            suggestions.save(state);
            return profile;
        });

        // The network request must complete outside the transaction and project lock.
        List<Candidate> candidates;
        try {
            candidates = ai.profileBenchmarkSuggestions(requestedProfile.fields(), requestedProfile.searchQuery(), progress);
        } catch (RestClientException exception) {
            throw new AiServiceException("Không thể tìm gợi ý benchmark từ hồ sơ.", exception);
        }
        if (candidates == null) {
            throw new AiServiceException("Kết quả gợi ý benchmark bị thiếu.", null);
        }
        var verified = verifiedSuggestions(candidates);

        return tx.execute(status -> {
            lockProject(userId, projectId);
            var currentProfile = confirmedProfile(projectId);
            var state = suggestions.findById(projectId).orElseThrow();
            if (!requestedProfile.equals(currentProfile) || !discoveryId.equals(state.getDiscoveryId())) {
                throw new ApiException(ErrorCode.CONFLICT,
                        "Hồ sơ hoặc lượt tìm benchmark đã thay đổi. Hãy thử lại.", HttpStatus.CONFLICT);
            }
            state.setProfileId(currentProfile.id());
            state.setProfileUpdatedAt(currentProfile.updatedAt());
            state.setSuggestions(verified);
            var origins = verified.stream().filter(item -> item.candidate().origin() != null)
                    .collect(java.util.stream.Collectors.toMap(BenchmarkSuggestionService::benchmarkKey,
                            item -> item.candidate().origin()));
            state.setAddedBenchmarks(state.getAddedBenchmarks().stream().map(saved -> {
                var candidate = saved.candidate();
                var origin = origins.get(benchmarkKey(saved));
                return origin == null ? saved : new Verified(saved.id(), new Candidate(candidate.name(),
                        candidate.originalPaperUrl(), candidate.reason(), candidate.evidence(), origin,
                        BenchmarkSuggestionDto.paperQuery(candidate.name(), origin)));
            }).toList());
            return response(state, currentProfile);
        });
    }

    public BenchmarkSuggestionDto add(UUID userId, UUID projectId, UUID suggestionId) {
        return tx.execute(status -> {
            lockProject(userId, projectId);
            var profile = confirmedProfile(projectId);
            var state = suggestions.findById(projectId).orElse(null);
            if (state != null && state.getAddedBenchmarks().stream().anyMatch(item -> item.id().equals(suggestionId))) {
                return response(state, profile);
            }
            if (profile == null) {
                throw profileNotConfirmed();
            }
            if (state == null || !wasSearched(state, profile)) {
                throw suggestionNotFound();
            }
            var selected = state.getSuggestions().stream().filter(item -> item.id().equals(suggestionId))
                    .findFirst().orElseThrow(BenchmarkSuggestionService::suggestionNotFound);
            if (state.getAddedBenchmarks().stream().noneMatch(item -> benchmarkKey(item).equals(benchmarkKey(selected)))) {
                var saved = new ArrayList<>(state.getAddedBenchmarks());
                saved.add(selected);
                state.setAddedBenchmarks(saved);
            }
            return response(state, profile);
        });
    }

    private void lockProject(UUID userId, UUID projectId) {
        entityManager.lock(projectAccess.requireOwned(userId, projectId), LockModeType.PESSIMISTIC_WRITE);
    }

    private record ProfileSnapshot(UUID id, Instant updatedAt, Map<?, ?> fields, String searchQuery) {}

    private ProfileSnapshot confirmedProfile(UUID projectId) {
        var profile = profiles.findFirstByProjectIdOrderByVersionDesc(projectId).orElse(null);
        if (profile == null || profile.getClarificationStatus() != ClarificationStatus.CLARIFIED
                || profile.getProfileData() == null
                || !(profile.getProfileData().get("fields") instanceof Map<?, ?> fields) || fields.isEmpty()) {
            return null;
        }
        var data = profile.getProfileData();
        String searchQuery = null;
        if ("CURRENT".equals(data.get("keyword_state"))
                && data.get("keyword_version") instanceof Number version
                && version.intValue() == profile.getVersion()
                && data.get("search_keywords") instanceof Map<?, ?> groups
                && !Boolean.TRUE.equals(groups.get("title_lookup"))
                && !Boolean.TRUE.equals(groups.get("independent"))
                && groups.get("queries") instanceof List<?> queries
                && !queries.isEmpty() && queries.getFirst() instanceof String query
                && !query.isBlank() && query.length() <= 500) {
            searchQuery = query.strip();
        }
        return new ProfileSnapshot(profile.getId(), profile.getUpdatedAt(), fields, searchQuery);
    }

    private ProfileSnapshot requireProfile(UUID projectId) {
        var profile = confirmedProfile(projectId);
        if (profile == null) {
            throw profileNotConfirmed();
        }
        return profile;
    }

    private static boolean wasSearched(ProjectBenchmarkSuggestions state, ProfileSnapshot profile) {
        return profile != null && profile.id().equals(state.getProfileId())
                && Objects.equals(profile.updatedAt(), state.getProfileUpdatedAt());
    }

    private static BenchmarkSuggestionDto response(ProjectBenchmarkSuggestions state, ProfileSnapshot profile) {
        boolean searched = wasSearched(state, profile);
        var items = new ArrayList<Item>();
        var addedKeys = new HashSet<String>();
        for (var saved : state.getAddedBenchmarks()) {
            items.add(saved.item(true));
            addedKeys.add(benchmarkKey(saved));
        }
        if (searched) {
            state.getSuggestions().stream().filter(item -> !addedKeys.contains(benchmarkKey(item)))
                    .map(item -> item.item(false)).forEach(items::add);
        }
        return new BenchmarkSuggestionDto(items, searched);
    }

    private static List<Verified> verifiedSuggestions(List<Candidate> candidates) {
        var keys = new HashSet<String>();
        return candidates.stream().filter(BenchmarkSuggestionService::hasEvidence)
                .map(candidate -> {
                    var evidence = candidate.evidence();
                    var checked = new BenchmarkSuggestionDto.Evidence(evidence.task(),
                            hasQuote(evidence.data()) ? evidence.data() : null,
                            hasQuote(evidence.metric()) ? evidence.metric() : null);
                     var origin = candidate.origin();
                     if (origin != null && (!hasText(origin.title()) || !isHttpUrl(origin.url()))) origin = null;
                     return new Verified(UUID.randomUUID(), new Candidate(candidate.name(),
                             candidate.originalPaperUrl(), candidate.reason(), checked, origin,
                             BenchmarkSuggestionDto.paperQuery(candidate.name(), origin)));
                })
                .filter(item -> keys.add(benchmarkKey(item))).toList();
    }

    private static boolean hasEvidence(Candidate candidate) {
        if (candidate == null || !hasText(candidate.name()) || !hasText(candidate.reason())
                || !isHttpUrl(candidate.originalPaperUrl()) || candidate.evidence() == null) {
            return false;
        }
        var evidence = candidate.evidence();
        return hasQuote(evidence.task());
    }

    private static boolean hasQuote(Quote quote) {
        return quote != null && isHttpUrl(quote.url()) && hasText(quote.quote());
    }

    private static boolean hasText(String value) {
        return value != null && !value.isBlank();
    }

    private static boolean isHttpUrl(String value) {
        if (!hasText(value)) return false;
        try {
            var uri = URI.create(value);
            return uri.getHost() != null && uri.getUserInfo() == null
                    && ("https".equalsIgnoreCase(uri.getScheme()) || "http".equalsIgnoreCase(uri.getScheme()));
        } catch (IllegalArgumentException exception) {
            return false;
        }
    }

    private static String benchmarkKey(Verified item) {
        return item.candidate().name().strip().replaceAll("\\s+", " ").toLowerCase(Locale.ROOT);
    }

    private static ResourceNotFoundException suggestionNotFound() {
        return new ResourceNotFoundException("Không tìm thấy gợi ý benchmark trong hồ sơ hiện tại.");
    }

    private static ApiException profileNotConfirmed() {
        return new ApiException(ErrorCode.CONFLICT, "Cần xác nhận hồ sơ trước khi tìm benchmark.", HttpStatus.CONFLICT);
    }
}
