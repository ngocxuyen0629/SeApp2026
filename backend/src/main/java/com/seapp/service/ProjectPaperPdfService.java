package com.seapp.service;

import java.io.IOException;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.HexFormat;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

import com.seapp.client.AiScholarClient;
import com.seapp.client.AiScholarClient.BenchmarkUpload;
import com.seapp.dto.BenchmarkSota;
import com.seapp.dto.paper.AddPaperRequest;
import com.seapp.dto.paper.PaperPdfDto;
import com.seapp.dto.paper.PaperPdfDto.BenchmarkSuggestion;
import com.seapp.entity.Paper;
import com.seapp.entity.ProjectPaperPdf;
import com.seapp.exception.AiServiceException;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperPdfRepository;
import com.seapp.repository.ProjectPaperPdfRepository.Snapshot;
import com.seapp.repository.ProjectPaperRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.CollectionUtils;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.multipart.MultipartFile;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
public class ProjectPaperPdfService {
    private static final long MAX_FILE_BYTES = 20 * 1024 * 1024;
    private static final byte[] PDF_SIGNATURE = "%PDF-".getBytes(StandardCharsets.US_ASCII);
    private static final Duration PENDING_LIFETIME = Duration.ofHours(24);
    private static final Set<String> BENCHMARK_ALIASES =
            Set.of("gsm8k", "math", "cityscapes", "cifar10", "cifar100", "imagenet1k");
    private static final Pattern ARXIV_ID = Pattern.compile(
            "^(?:(?:https?://(?:www\\.)?arxiv\\.org/(?:abs|pdf)/)|(?:https?://doi\\.org/)?10\\.48550/arxiv\\.|arxiv:\\s*)?"
                    + "(\\d{4}\\.\\d{4,5}|[a-z][a-z.\\-]+/\\d{7})(?:v\\d+)?(?:\\.pdf)?(?:[?#].*)?$");

    private final ProjectAccessService projectAccess;
    private final ProjectPaperPdfRepository uploads;
    private final ProjectPaperRepository projectPapers;
    private final PaperService papers;
    private final AiScholarClient aiClient;
    private final PaperMapper mapper;
    private final ObjectMapper json;
    private final EntityManager entityManager;
    private final TransactionTemplate tx;

    public List<BenchmarkSuggestion> suggestBenchmarks(UUID userId, UUID projectId, MultipartFile file) {
        projectAccess.requireOwned(userId, projectId);
        byte[] pdf = readPdf(file);
        try {
            var suggestions = aiClient.benchmarkSuggestions(pdf);
            if (suggestions == null) {
                throw new AiServiceException("The benchmark suggestion result is missing.", null);
            }
            return suggestions;
        } catch (RestClientResponseException exception) {
            throw switch (exception.getStatusCode().value()) {
                case 413 -> new ApiException(ErrorCode.INVALID_REQUEST,
                        "The PDF exceeds the size or page limit.", HttpStatus.CONTENT_TOO_LARGE);
                case 422 -> new ApiException(ErrorCode.INVALID_REQUEST,
                        "Could not read the PDF. The file may be damaged or encrypted.", HttpStatus.UNPROCESSABLE_CONTENT);
                case 504 -> inspectionTimeout();
                default -> readingFailed(exception);
            };
        } catch (RestClientException exception) {
            throw readingFailed(exception);
        }
    }

    public PaperPdfDto inspect(UUID userId, UUID projectId, MultipartFile file, String benchmark) {
        projectAccess.requireOwned(userId, projectId);
        String name = benchmarkName(benchmark);
        String lookupKey = benchmarkKey(name);
        byte[] pdf = readPdf(file);
        String sha256 = digest(pdf);
        var existing = findActive(projectId, sha256, lookupKey);
        if (existing.isPresent()) {
            return toDto(existing.get(), linkedPapers(projectId));
        }

        BenchmarkUpload analysis;
        try {
            analysis = aiClient.benchmarkUpload(name, pdf);
        } catch (RestClientException exception) {
            throw readingFailed(exception);
        }
        if (analysis == null || analysis.evidence() == null || analysis.readStatus() == null) {
            throw new AiServiceException("The PDF reading result is missing.", null);
        }
        String fullText = cleanText(analysis.fullText());
        if ("timeout".equals(analysis.readStatus()) && fullText == null
                && CollectionUtils.isEmpty(analysis.evidence().results())
                && CollectionUtils.isEmpty(analysis.evidence().visualObservations())) {
            throw inspectionTimeout();
        }
        String key = benchmarkKey(benchmarkName(analysis.evidence().benchmark()));
        var metadata = analysis.metadata();
        return tx.execute(status -> {
            lockProject(userId, projectId);
            var saved = findActive(projectId, sha256, key);
            if (saved.isPresent()) {
                return toDto(saved.get(), linkedPapers(projectId));
            }
            uploads.deleteExpiredDuplicate(projectId, sha256, key, cutoff());
            var upload = uploads.save(ProjectPaperPdf.builder()
                    .projectId(projectId)
                    .sha256(sha256)
                    .benchmarkKey(key)
                    .pdf(pdf)
                    .fullText(fullText)
                    .readStatus(analysis.readStatus())
                    .title(suggestedTitle(metadata == null ? null : metadata.title(), file.getOriginalFilename()))
                    .doi(normalizeDoi(metadata == null ? null : metadata.doi()))
                    .arxivId(arxivId(metadata == null ? null : metadata.arxivId()))
                    .evidence(mapper.toJson(analysis.evidence()))
                    .reviewReasons(mapper.toJson(analysis.reviewReasons() == null ? List.of() : analysis.reviewReasons()))
                    .createdAt(Instant.now())
                    .build());
            return snapshot(projectId, upload.getId());
        });
    }

    public PaperPdfDto confirm(UUID userId, UUID projectId, UUID uploadId, String title) {
        try {
            return confirmInTransaction(userId, projectId, uploadId, title);
        } catch (DataIntegrityViolationException race) {
            // Another project can create the same global paper before this transaction commits.
            return confirmInTransaction(userId, projectId, uploadId, title);
        }
    }

    private PaperPdfDto confirmInTransaction(UUID userId, UUID projectId, UUID uploadId, String title) {
        return tx.execute(status -> {
            lockProject(userId, projectId);
            var upload = uploads.lockByIdAndProjectId(uploadId, projectId)
                    .filter(row -> active(row.getPaperId(), row.getCreatedAt(), cutoff()))
                    .orElseThrow(ProjectPaperPdfService::uploadNotFound);
            if (upload.getPaperId() != null) {
                if (!projectPapers.existsByProjectIdAndPaperId(projectId, upload.getPaperId())) {
                    papers.linkPaper(userId, projectId, upload.getPaperId());
                }
                return snapshot(projectId, uploadId);
            }
            UUID matched = matchPaper(linkedPapers(projectId), upload.getDoi(), upload.getArxivId())
                    .or(() -> uploads.findFirstByProjectIdAndSha256AndPaperIdIsNotNullOrderByConfirmedAtDescIdDesc(
                            projectId, upload.getSha256()).map(Snapshot::getPaperId))
                    .orElse(null);
            String confirmedTitle = cleanText(title);
            if (matched == null && confirmedTitle == null) {
                throw new IllegalArgumentException("Please confirm the paper title.");
            }
            var paper = matched != null ? papers.linkPaper(userId, projectId, matched).paper()
                    : papers.addPaper(userId, projectId, new AddPaperRequest(confirmedTitle, upload.getDoi(),
                            null, null, null, null, upload.getArxivId() == null ? null : "arxiv",
                            upload.getArxivId(), List.of())).paper();
            upload.setPaperId(paper.id());
            upload.setTitle(paper.title());
            upload.setConfirmedAt(Instant.now());
            return snapshot(projectId, uploadId);
        });
    }

    public List<PaperPdfDto> list(UUID userId, UUID projectId, String benchmark) {
        projectAccess.requireOwned(userId, projectId);
        var rows = benchmark == null || benchmark.isBlank()
                ? uploads.findByProjectIdOrderByCreatedAtDesc(projectId)
                : uploads.findByProjectIdAndBenchmarkKeyOrderByCreatedAtDesc(projectId, benchmarkKey(benchmarkName(benchmark)));
        Instant cutoff = cutoff();
        var linked = linkedPapers(projectId);
        return rows.stream().filter(row -> active(row.getPaperId(), row.getCreatedAt(), cutoff))
                .filter(row -> row.getPaperId() == null || isLinked(linked, row.getPaperId()))
                .map(row -> toDto(row, linked)).toList();
    }

    public byte[] file(UUID userId, UUID projectId, UUID uploadId) {
        projectAccess.requireOwned(userId, projectId);
        return uploads.findByIdAndProjectId(uploadId, projectId, ProjectPaperPdfRepository.FileContent.class)
                .filter(row -> active(row.getPaperId(), row.getCreatedAt(), cutoff()))
                .orElseThrow(ProjectPaperPdfService::uploadNotFound).getPdf();
    }

    @Scheduled(fixedDelay = 60, timeUnit = TimeUnit.MINUTES)
    @Transactional
    public void deleteExpiredInspections() {
        uploads.deleteExpired(cutoff());
    }

    private void lockProject(UUID userId, UUID projectId) {
        entityManager.lock(projectAccess.requireOwned(userId, projectId), LockModeType.PESSIMISTIC_WRITE);
    }

    private Optional<Snapshot> findActive(UUID projectId, String sha256, String key) {
        return uploads.findByProjectIdAndSha256AndBenchmarkKey(projectId, sha256, key)
                .filter(row -> active(row.getPaperId(), row.getCreatedAt(), cutoff()));
    }

    private PaperPdfDto snapshot(UUID projectId, UUID uploadId) {
        var row = uploads.findByIdAndProjectId(uploadId, projectId, Snapshot.class)
                .orElseThrow(ProjectPaperPdfService::uploadNotFound);
        return toDto(row, linkedPapers(projectId));
    }

    private PaperPdfDto toDto(Snapshot row, List<Paper> linked) {
        UUID confirmed = row.getPaperId();
        UUID paperId = confirmed != null && isLinked(linked, confirmed) ? confirmed : null;
        UUID matched = paperId != null ? null : confirmed != null ? confirmed
                : matchPaper(linked, row.getDoi(), row.getArxivId()).orElse(null);
        return new PaperPdfDto(row.getId(), paperId, matched, row.getTitle(), row.getReadStatus(),
                json.readValue(row.getEvidence(), BenchmarkSota.class), mapper.readStringList(row.getReviewReasons()));
    }

    private List<Paper> linkedPapers(UUID projectId) {
        return projectPapers.findAllByProject(projectId).stream().map(link -> link.getPaper()).toList();
    }

    private static boolean isLinked(List<Paper> linked, UUID paperId) {
        return linked.stream().anyMatch(paper -> paper.getId().equals(paperId));
    }

    private static Optional<UUID> matchPaper(List<Paper> linked, String doi, String arxivId) {
        if (doi == null && arxivId == null) {
            return Optional.empty();
        }
        if (doi != null) {
            var match = linked.stream().filter(paper -> doi.equals(normalizeDoi(paper.getDoi()))).findFirst();
            if (match.isPresent()) {
                return match.map(Paper::getId);
            }
        }
        String preprint = arxivId == null ? arxivId(doi) : arxivId;
        return preprint == null ? Optional.empty() : linked.stream()
                .filter(paper -> preprint.equals(arxivId(paper.getDoi()))
                        || preprint.equals(arxivId(paper.getSourceUrl()))
                        || ("arxiv".equalsIgnoreCase(paper.getSourceProvider())
                                && preprint.equals(arxivId(paper.getExternalId()))))
                .map(Paper::getId).findFirst();
    }

    private static byte[] readPdf(MultipartFile file) {
        if (file == null || file.isEmpty()) {
            throw new IllegalArgumentException("Please choose a PDF file.");
        }
        if (file.getSize() > MAX_FILE_BYTES) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "The PDF exceeds the 20 MiB limit.",
                    HttpStatus.CONTENT_TOO_LARGE);
        }
        try {
            byte[] data = file.getBytes();
            if (data.length < PDF_SIGNATURE.length
                    || !Arrays.equals(data, 0, PDF_SIGNATURE.length, PDF_SIGNATURE, 0, PDF_SIGNATURE.length)) {
                throw new IllegalArgumentException("The selected file is not a PDF.");
            }
            return data;
        } catch (IOException exception) {
            throw new IllegalArgumentException("Could not read the uploaded PDF file.", exception);
        }
    }

    private static String digest(byte[] data) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(data));
        } catch (NoSuchAlgorithmException exception) {
            throw new IllegalStateException("SHA-256 is unavailable", exception);
        }
    }

    private static String benchmarkName(String name) {
        if (name == null || name.codePointCount(0, name.length()) > 100 || name.indexOf(0) >= 0) {
            throw new IllegalArgumentException("Benchmark name must be 2 to 100 characters.");
        }
        String stripped = name.replaceAll("(?U)\\s+", " ").strip();
        if (stripped.codePointCount(0, stripped.length()) < 2) {
            throw new IllegalArgumentException("Benchmark name must be 2 to 100 characters.");
        }
        return stripped;
    }

    private static String benchmarkKey(String name) {
        String key = name.toLowerCase(Locale.ROOT);
        String compact = key.replace("-", "").replace(" ", "");
        return BENCHMARK_ALIASES.contains(compact) ? compact : key;
    }

    private static String suggestedTitle(String title, String filename) {
        String suggested = cleanText(title);
        if (suggested == null && filename != null) {
            suggested = cleanText(filename.replaceFirst("^.*[/\\\\]", "").replaceFirst("(?i)\\.pdf$", ""));
        }
        if (suggested == null) {
            return "PDF document";
        }
        return suggested.codePoints().limit(500)
                .collect(StringBuilder::new, StringBuilder::appendCodePoint, StringBuilder::append).toString();
    }

    private static String cleanText(String text) {
        String clean = text == null ? "" : text.replace("\0", "").strip();
        return clean.isEmpty() ? null : clean;
    }

    private static String normalizeDoi(String value) {
        String text = cleanText(value);
        if (text == null) {
            return null;
        }
        String doi = text.toLowerCase(Locale.ROOT).replaceFirst("^(?:https?://(?:dx\\.)?doi\\.org/|doi:\\s*)", "");
        return doi.isBlank() || doi.length() > 255 ? null : doi;
    }

    private static String arxivId(String value) {
        if (value == null) {
            return null;
        }
        var matcher = ARXIV_ID.matcher(value.strip().toLowerCase(Locale.ROOT));
        return matcher.matches() ? matcher.group(1) : null;
    }

    private static Instant cutoff() {
        return Instant.now().minus(PENDING_LIFETIME);
    }

    private static boolean active(UUID paperId, Instant createdAt, Instant cutoff) {
        return paperId != null || createdAt.isAfter(cutoff);
    }

    private static ResourceNotFoundException uploadNotFound() {
        return new ResourceNotFoundException("PDF not found in this project.");
    }

    private static ApiException inspectionTimeout() {
        return new ApiException(ErrorCode.INTERNAL_ERROR, "Reading the PDF timed out. Please try again.",
                HttpStatus.GATEWAY_TIMEOUT);
    }

    private static RuntimeException readingFailed(RestClientException exception) {
        if (exception instanceof ResourceAccessException
                && exception.getMostSpecificCause() instanceof SocketTimeoutException) {
            return inspectionTimeout();
        }
        return new AiServiceException("Could not read the PDF right now. Please try again.", exception);
    }
}
