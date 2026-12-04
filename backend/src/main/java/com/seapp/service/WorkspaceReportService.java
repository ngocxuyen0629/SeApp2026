package com.seapp.service;

import java.net.URI;
import java.time.Instant;
import java.util.*;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.fasterxml.jackson.annotation.JsonProperty;
import com.seapp.client.ClarificationClient;
import com.seapp.dto.BenchmarkBaseline;
import com.seapp.dto.BenchmarkSota;
import com.seapp.dto.gap.GapDto;
import com.seapp.dto.gap.GapReference;
import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.ReportEvidenceReference;
import com.seapp.dto.verification.GapVerificationReportResponse;
import com.seapp.dto.verification.ReportPaperDto;
import com.seapp.entity.WorkspaceChatTurn;
import com.seapp.entity.LiteratureSearch;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.LiteratureSearchRepository;
import com.seapp.repository.LiteratureSearchResultRepository;
import com.seapp.repository.WorkspaceChatTurnRepository;
import com.seapp.enums.RelevanceStatus;
import com.seapp.enums.SearchStatus;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
public class WorkspaceReportService {
    private static final String AUTOMATIC_PAPER_SEARCH = "Tự động tìm bài sau khi xác nhận hồ sơ";
    private static final int MAX_COMPARE_PAPERS = 20;
    private final ProjectAccessService access;
    private final PaperService papers;
    private final LiteratureSearchService literature;
    private final LiteratureSearchRepository searches;
    private final LiteratureSearchResultRepository searchResults;
    private final ProjectPaperRepository selections;
    private final GapDiscoveryService gaps;
    private final GapVerificationService verification;
    private final WorkspaceChatTurnRepository turns;
    private final ClarificationClient ai;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    private final EntityManager em;
    @Value("${M4_CODE_MODE_ENABLED:false}")
    private boolean codeModeEnabled;

    public record Turn(UUID id, String userText, String text, String section, Instant createdAt,
                       List<GapReference> gapReferences,
                       @JsonInclude(JsonInclude.Include.NON_NULL) List<ReportEvidenceReference> evidenceReferences) {
        static Turn of(WorkspaceChatTurn t) {
            var references = t.getEvidenceReferences();
            return new Turn(t.getId(), t.getUserText(), t.getResponseText(), t.getSection(), t.getCreatedAt(),
                    t.getGapReferences(), references == null ? null : List.copyOf(references));
        }
    }
    private record Snapshot(String table, String context, List<GapReference> gapReferences,
                            List<ReportEvidenceReference> evidenceReferences, CodeModeInput codeMode) { }
    private record CodeModePaper(String id, String title, String doi,
                                 @JsonProperty("source_url") String sourceUrl) { }
    private record CodeModeInput(String benchmark, List<CodeModePaper> papers, String baselineTable) { }
    private record CodeModeReport(String analysis, String table, List<ReportEvidenceReference> sources) { }
    private record CitedEvidence(EvidenceDto source, ReportEvidenceReference reference) { }
    public record Prepared(Turn existing, Snapshot snapshot) { }
    public record PaperReport(Turn existing, String table) { }
    public record BenchmarkSelection(@jakarta.validation.constraints.NotNull UUID searchId,
                                     @jakarta.validation.constraints.NotBlank @jakarta.validation.constraints.Size(max = 250) String benchmark) { }

    public List<Turn> messages(UUID userId, UUID projectId) {
        return tx.execute(s -> {
            access.requireOwned(userId, projectId);
            return turns.findByProjectIdOrderByCreatedAtAscIdAsc(projectId).stream().map(Turn::of).toList();
        });
    }

    public Turn reply(UUID userId, UUID projectId, UUID requestId, String text, String section, String executionNote) {
        return reply(userId, projectId, requestId, text, section, executionNote, null, null);
    }

    public Turn reply(UUID userId, UUID projectId, UUID requestId, String text, String section, String executionNote,
                      UUID verificationGapId, UUID verificationSnapshotId) {
        return reply(userId, projectId, requestId, text, section, executionNote, verificationGapId, verificationSnapshotId, null);
    }

    public Turn reply(UUID userId, UUID projectId, UUID requestId, String text, String section, String executionNote,
                      UUID verificationGapId, UUID verificationSnapshotId, BenchmarkSelection benchmarkSelection) {
        var prepared = prepareReport(userId, projectId, requestId, text, section, verificationGapId, verificationSnapshotId,
                benchmarkSelection);
        return finishReport(userId, projectId, requestId, text, section, executionNote, prepared, null);
    }

    public Prepared prepareReport(UUID userId, UUID projectId, UUID requestId, String text, String section,
                                  UUID verificationGapId, UUID verificationSnapshotId) {
        return prepareReport(userId, projectId, requestId, text, section, verificationGapId, verificationSnapshotId, null);
    }

    private Prepared prepareReport(UUID userId, UUID projectId, UUID requestId, String text, String section,
                                  UUID verificationGapId, UUID verificationSnapshotId, BenchmarkSelection benchmarkSelection) {
        return tx.execute(s -> {
            access.requireOwned(userId, projectId);
            var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
            return existing.isPresent() ? new Prepared(replay(existing.get(), text, section), null)
                    : new Prepared(null, snapshot(userId, projectId, section, verificationGapId, verificationSnapshotId,
                            benchmarkSelection));
        });
    }

    public Turn finishReport(UUID userId, UUID projectId, UUID requestId, String text, String section,
                             String executionNote, Prepared prepared, Consumer<String> onText) {
        if (prepared.existing() != null) return prepared.existing();
        var snapshot = prepared.snapshot();
        String analysis;
        var comparison = snapshot.codeMode() == null ? null : compareWithCodeMode(text, snapshot.codeMode());
        if (comparison != null) {
            analysis = comparison.analysis();
            snapshot = new Snapshot(comparison.table() + snapshot.codeMode().baselineTable(), snapshot.context(),
                    snapshot.gapReferences(), comparison.sources(), null);
            if (onText != null) onText.accept(analysis);
        } else try {
            // No database connection or row lock spans the model call.
            var body = json.valueToTree(Map.of("question", text, "section", section,
                    "snapshot", prepared.snapshot().table(), "context", prepared.snapshot().context(), "execution_note", executionNote));
            if (onText == null) {
                var response = ai.report(projectId, body);
                analysis = response == null ? "" : response.path("analysis").asText("");
            } else {
                analysis = ai.streamResearchReport(projectId, body, json, onText);
            }
            if (analysis.isBlank()) throw new RestClientException("Empty report");
        } catch (RestClientException | tools.jackson.core.JacksonException e) {
            analysis = "Chưa tạo được phần nhận xét AI. Bảng dưới đây là dữ liệu đã lưu; không tự chạy lại thao tác phân tích.";
        }
        if (snapshot.evidenceReferences() != null) {
            analysis = analysis.replaceAll("(\\[E[1-9]\\d*\\])(?=\\[E[1-9]\\d*\\])", "$1 ");
        }
        String content = "## " + switch (section) {
            case "matrix" -> "So sánh các bài báo";
            case "gaps" -> "Khoảng trống nghiên cứu";
            case "directions" -> "Hướng nghiên cứu";
            default -> throw new IllegalArgumentException("Unknown report section");
        } + "\n\n" + citationLinks(snapshot.evidenceReferences()) + analysis + "\n\n" + snapshot.table()
                + "\n\n> Bảng là ảnh chụp dữ liệu tại thời điểm trả lời. Nhận xét AI không thay thế việc kiểm tra nguồn."
                + (executionNote.isBlank() ? "" : "\n\nKết quả thao tác: " + executionNote);
        return save(userId, projectId, requestId, text, section, content,
                snapshot.gapReferences(), snapshot.evidenceReferences());
    }

    private CodeModeReport compareWithCodeMode(String text, CodeModeInput input) {
        try {
            var result = ai.compareCodeMode(json.valueToTree(Map.of(
                    "question", text.isBlank() ? "/compare" : text, "benchmark", input.benchmark(),
                    "papers", input.papers())));
            if (result == null) return null;
            var report = result.path("report");
            var analysis = report.path("analysis").asText("");
            var table = report.path("table").asText("");
            if (analysis.isBlank() || table.isBlank() || !report.path("sources").isObject()) return null;
            var papersById = input.papers().stream()
                    .collect(Collectors.toMap(CodeModePaper::id, CodeModePaper::title));
            var sources = new ArrayList<ReportEvidenceReference>();
            for (var field : report.path("sources").properties()) {
                var source = field.getValue();
                var title = papersById.get(source.path("paper").asText());
                var quote = source.path("quote").asText("");
                var url = sourceUrl(source.path("source_url").asText(""));
                if (!field.getKey().matches("E[1-9][0-9]*") || title == null || quote.isBlank() || url == null) return null;
                sources.add(new ReportEvidenceReference(field.getKey(), title, null, quote, url,
                        source.path("protocol_quote").asText(null)));
            }
            return sources.isEmpty() ? null : new CodeModeReport(analysis, table, sources);
        } catch (RestClientException | tools.jackson.core.JacksonException error) {
            return null;
        }
    }

    private Map<UUID, String> selectedDocumentUrls(UUID search, Set<UUID> selected) {
        var result = new HashMap<UUID, String>();
        if (selected.isEmpty()) return result;
        for (var row : searchResults.findBySearch_IdAndPaper_IdIn(search, selected)) {
            if (row.getRawResult() == null) continue;
            try {
                var metadata = json.readTree(row.getRawResult());
                if (metadata.isTextual()) metadata = json.readTree(metadata.asText());
                var url = sourceUrl(metadata.path("m3DocumentUrl").asText(""));
                if (url != null) result.put(row.getPaper().getId(), url);
            } catch (tools.jackson.core.JacksonException malformedLegacyResult) {
                // The paper's saved source is still available as a fallback.
            }
        }
        return result;
    }

    public PaperReport preparePaperReport(UUID userId, UUID projectId, UUID requestId, String text, UUID searchId) {
        access.requireOwned(userId, projectId);
        var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
        if (existing.isPresent()) return new PaperReport(replay(existing.get(), text, "papers"), null);

        var search = literature.getById(userId, searchId);
        if (!projectId.equals(search.projectId())) throw new ResourceNotFoundException("Literature search not found");
        if (search.results().isEmpty()) {
            var table = new StringBuilder(
                    "Danh sách xếp hạng chưa có bài báo. Hãy mở tab Papers để kiểm tra các ứng viên đã lọc sơ nếu có.");
            appendBenchmarkBaselines(table, search.benchmarkBaselines());
            return new PaperReport(null, table.toString());
        }

        var table = new StringBuilder("| Bài báo | Năm | Trích dẫn | Nơi công bố | Nguồn |\n| --- | --- | ---: | --- | --- |\n");
        search.results().stream().limit(20).forEach(result -> {
            var paper = result.paper();
            String url = sourceUrl(paper.sourceUrl());
            if (url == null && paper.doi() != null) url = sourceUrl("https://doi.org/" + paper.doi());
            String source = url == null ? cell(paper.sourceProvider()) : "[Mở nguồn](" + url + ")";
            table.append("| ").append(cell(paper.title()))
                    .append(" | ").append(cell(Objects.toString(paper.publicationYear(), null)))
                    .append(" | ").append(cell(Objects.toString(result.citationCount(), null)))
                    .append(" | ").append(cell(paper.publicationVenue()))
                    .append(" | ").append(source).append(" |\n");
        });
        table.append("\nHiển thị ").append(Math.min(20, search.results().size()))
                .append("/").append(search.results().size()).append(" bài báo từ lượt tìm này.");
        long withoutAbstract = search.results().stream().filter(result ->
                result.paper().abstractText() == null || result.paper().abstractText().isBlank()).count();
        if (withoutAbstract > 0) {
            table.append(" Trong toàn bộ lượt tìm, ").append(withoutAbstract).append(" bài chưa có tóm tắt trong chỉ mục.");
        }
        table.append(" Hãy kiểm tra ngôn ngữ và tình trạng bình duyệt ở nguồn gốc trước khi chọn bài.");
        appendBenchmarkBaselines(table, search.benchmarkBaselines());
        return new PaperReport(null, table.toString());
    }

    public Turn finishPaperReport(UUID userId, UUID projectId, UUID requestId, String text,
                                  String executionNote, PaperReport report, Consumer<String> onText) {
        if (report.existing() != null) return report.existing();
        String summary;
        try {
            var body = json.valueToTree(Map.of("question", text.isEmpty() ? AUTOMATIC_PAPER_SEARCH : text,
                    "table", report.table(), "execution_note", executionNote));
            summary = ai.streamPaperSummary(projectId, body, json, onText);
        } catch (RestClientException | tools.jackson.core.JacksonException e) {
            summary = "Chưa tạo được phần tóm tắt AI. Kết quả tìm bài đã được ghi ở dưới.";
        }
        String title = text.isEmpty() ? AUTOMATIC_PAPER_SEARCH : "Kết quả tìm bài báo";
        String content = "## " + title + "\n\n" + summary + "\n\n" + report.table() + "\n\n" + cell(executionNote);
        return save(userId, projectId, requestId, text, "papers", content, null, null);
    }

    public Turn finishAutomaticPaperReport(UUID userId, UUID projectId, UUID searchId, String query, int count,
                                           PaperReport prepared, Consumer<String> onText) {
        if (prepared.existing() != null) return prepared.existing();
        String note = "Đã tìm theo truy vấn “" + query + "”. Có " + count + " bài báo từ lượt tìm này.";
        var existing = turns.findByProjectIdAndRequestId(projectId, searchId);
        if (existing.isPresent()) return replay(existing.get(), "", "papers");
        return finishPaperReport(userId, projectId, searchId, "", note, prepared, onText);
    }

    private Turn save(UUID userId, UUID projectId, UUID requestId, String text, String section, String content,
                      List<GapReference> gapReferences, List<ReportEvidenceReference> evidenceReferences) {
        return tx.execute(s -> {
            var project = access.requireOwned(userId, projectId);
            em.lock(project, LockModeType.PESSIMISTIC_WRITE);
            var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
            if (existing.isPresent()) return replay(existing.get(), text, section);
            return Turn.of(turns.saveAndFlush(WorkspaceChatTurn.builder().project(project).requestId(requestId)
                    .userText(text).section(section).responseText(content).gapReferences(gapReferences)
                    .evidenceReferences(evidenceReferences)
                    .createdAt(Instant.now().truncatedTo(java.time.temporal.ChronoUnit.MICROS)).build()));
        });
    }

    private Turn replay(WorkspaceChatTurn turn, String text, String section) {
        if (!turn.getUserText().equals(text) || !turn.getSection().equals(section)) {
            throw new ApiException(ErrorCode.CONFLICT, "Mã yêu cầu đã được dùng cho nội dung khác.", HttpStatus.CONFLICT);
        }
        return Turn.of(turn);
    }

    // shortcut: snapshots show 20 rows and the writer sees 50 sources; add paging for larger chat reports.
    private Snapshot snapshot(UUID userId, UUID projectId, String section, UUID verificationGapId, UUID verificationSnapshotId,
                              BenchmarkSelection benchmarkSelection) {
        if (benchmarkSelection != null && !section.equals("matrix")) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Chỉ dùng lượt tìm benchmark cho báo cáo so sánh.");
        }
        if (verificationGapId != null && !section.equals("gaps")) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Chỉ dùng mã khoảng trống cho báo cáo kiểm chứng.");
        }
        if (verificationGapId == null && verificationSnapshotId != null) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Cần mã khoảng trống cho lượt kiểm chứng.");
        }
        List<GapReference> gapReferences = null;
        String verificationTarget = null;
        CodeModeInput codeMode = null;
        var verificationEvidence = new HashMap<UUID, String>();
        var sources = new LinkedHashMap<UUID, CitedEvidence>();
        var table = new StringBuilder();
        var context = new ArrayList<Map<String, String>>();
        switch (section) {
            case "matrix" -> {
                var included = selections.findAllByProject(projectId).stream()
                        .filter(p -> p.getRelevanceStatus() == RelevanceStatus.SELECTED).map(p -> p.getPaper()).toList();
                var selected = included.stream().map(p -> p.getId()).collect(Collectors.toSet());
                var rows = papers.matrix(userId, projectId, null).rows().stream()
                        .filter(r -> r.analyzed() && (selected.isEmpty() || selected.contains(r.paper().id()))).toList();
                table.append("| Bài báo | Phương pháp | Dữ liệu | Kết quả | Hạn chế |\n| --- | --- | --- | --- | --- |\n");
                for (var row : rows.stream().limit(20).toList()) {
                    var fields = new LinkedHashMap<String, String>();
                    fields.put("paper", cell(row.paper().title()));
                    row.cells().forEach((key, value) -> fields.put(key, cell(value.reported() ? value.value() : null)));
                    context.add(fields);
                    String title = cell(row.paper().title());
                    String url = paperSourceUrl(row.paper().doi(), row.paper().sourceUrl());
                    table.append("| ").append(url == null ? title : "[" + title + "](<" + url + ">)")
                            .append(" (").append(cell(row.paper().evidenceLevel())).append(") | ");
                    for (String field : List.of("methodology", "dataset_or_sample", "main_findings", "limitations")) {
                        AnalysisFieldDto value = row.cells().get(field);
                        table.append(cell(value != null && value.reported() ? value.value() : null));
                        if (value != null && value.reported() && value.evidence() != null) {
                            value.evidence().forEach(e -> table.append(" [")
                                    .append(cite(sources, e, value.value()).label()).append("]"));
                        }
                        table.append(" | ");
                    }
                    table.append("\n");
                }
                table.append("\nHiển thị ").append(Math.min(20, rows.size())).append("/").append(rows.size()).append(" bài đã phân tích.\n");
                if (benchmarkSelection != null) {
                    var search = searches.findByIdAndProjectIdAndStatus(benchmarkSelection.searchId(), projectId, SearchStatus.COMPLETED)
                            .orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy lượt tìm benchmark đã hoàn tất."));
                    var benchmarkTable = new StringBuilder();
                    appendSelectedBenchmark(benchmarkTable, search, benchmarkSelection.benchmark());
                    table.append(benchmarkTable);
                    if (codeModeEnabled) {
                        var documentUrls = selectedDocumentUrls(search.getId(), selected);
                        var comparePapers = included.stream()
                                .filter(p -> p.getDoi() != null || p.getSourceUrl() != null || documentUrls.containsKey(p.getId()))
                                .sorted(Comparator.comparing(p -> p.getId()))
                                .limit(MAX_COMPARE_PAPERS)
                                .map(p -> new CodeModePaper(p.getId().toString(), p.getTitle(), p.getDoi(),
                                        documentUrls.getOrDefault(p.getId(), p.getSourceUrl())))
                                .toList();
                        if (comparePapers.size() >= 2) {
                            var baselineTable = search.getBenchmarkBaselines() == null ? "" : benchmarkTable.toString();
                            codeMode = new CodeModeInput(benchmarkSelection.benchmark(), comparePapers, baselineTable);
                        }
                    }
                }
            }
            case "gaps" -> {
                var rows = gaps.list(userId, projectId);
                var displayed = new ArrayList<>(rows.stream().limit(20).toList());
                GapVerificationReportResponse snapshotReport = null;
                if (verificationGapId != null) {
                    var target = rows.stream().filter(gap -> gap.id().equals(verificationGapId))
                            .findFirst().orElseThrow(() -> new ResourceNotFoundException("Không tìm thấy khoảng trống kiểm chứng."));
                    snapshotReport = verification.completedSnapshotReport(verificationGapId, verificationSnapshotId).orElse(null);
                    target.evidenceLinks().forEach(link -> verificationEvidence.put(link.evidenceId(), link.explanation()));
                    if (!displayed.contains(target)) displayed.set(displayed.size() - 1, target);
                }
                var snapshotEvidence = snapshotReport == null ? Set.<UUID>of() : snapshotReport.papers().stream()
                        .map(ReportPaperDto::evidenceId).filter(Objects::nonNull).collect(Collectors.toUnmodifiableSet());
                var references = new ArrayList<GapReference>();
                table.append("| # | Khoảng trống | Loại / xuất xứ | Trạng thái | Căn cứ |\n| --- | --- | --- | --- | --- |\n");
                int position = 0;
                for (var gap : displayed) {
                    boolean isTarget = gap.id().equals(verificationGapId);
                    var stored = isTarget ? snapshotReport : null;
                    var title = stored == null ? gap.title() : Objects.toString(stored.gapTitle(), gap.title());
                    var description = stored == null ? gap.description() : Objects.toString(stored.gapDescription(), gap.description());
                    var gapType = stored == null ? gap.gapType().name() : Objects.toString(stored.gapType(), gap.gapType().name());
                    var status = stored == null ? gap.verificationStatus().name() : Objects.toString(stored.status(), gap.verificationStatus().name());
                    var reasoning = stored == null ? gap.reasoningSummary() : Objects.toString(stored.reasoningSummary(), gap.reasoningSummary());
                    var limitations = stored == null ? gap.knownLimitations() : Objects.requireNonNullElse(stored.knownLimitations(), gap.knownLimitations());
                    if (isTarget) verificationTarget = title;
                    references.add(new GapReference(gap.id(), title));
                    context.add(Map.of("gap", cell(title), "description", cell(description),
                            "reasoning", cell(reasoning), "limitations", cell(String.join("; ", limitations))));
                    table.append("| ").append(++position).append(" | ").append(cell(title)).append(" | ").append(cell(gapType + " / " + gap.claimOrigin()))
                            .append(" | ").append(cell(status)).append(" | ").append(cell(reasoning));
                    List<GapDto.EvidenceLinkDto> rowEvidence = snapshotReport != null && !isTarget
                            ? List.of() : gap.evidenceLinks();
                    for (var link : rowEvidence) {
                        try {
                            var source = papers.evidence(userId, projectId, link.evidenceId());
                            // Verification evidence carries an assessment. Original paper evidence carries the excerpt directly.
                            if (snapshotReport != null && source.claim() != null && !snapshotEvidence.contains(source.id())) {
                                continue;
                            }
                            String claim = verificationEvidence.getOrDefault(link.evidenceId(), link.explanation());
                            table.append(" [").append(cite(sources, source, claim).label()).append("]");
                        } catch (ResourceNotFoundException ignored) {
                            table.append(" (nguồn hiện không khả dụng)");
                        }
                    }
                    table.append(" |\n");
                }
                gapReferences = List.copyOf(references);
                table.append("\nHiển thị ").append(Math.min(20, rows.size())).append("/").append(rows.size())
                        .append(" khoảng trống. PROPOSED/NEEDS_REVIEW là đề xuất, không phải kết luận đã được xác nhận.\n");
            }
            case "directions" -> {
                var rows = gaps.listDirections(userId, projectId);
                table.append("| Hướng nghiên cứu | Câu hỏi / vấn đề | Phương pháp | Điểm mới / khả thi / tác động (trên 5) | Lựa chọn |\n| --- | --- | --- | --- | --- |\n");
                for (var direction : rows.stream().limit(20).toList()) {
                    var d = direction.details();
                    context.add(Map.of("direction", cell(direction.title()), "rationale", cell(direction.rationale()),
                            "details", cell(d == null ? null : json.writeValueAsString(d))));
                    String question = d == null || d.researchQuestion() == null || d.researchQuestion().isBlank() ? direction.problemStatement() : d.researchQuestion();
                    table.append("| ").append(cell(direction.title())).append(" | ").append(cell(question))
                            .append(" | ").append(cell(direction.proposedMethod())).append(" | ")
                            .append(d == null ? "Chưa đánh giá" : score(d.novelty()) + " / " + score(d.feasibility()) + " / " + score(d.impact()))
                            .append(" | ").append(cell(direction.selectionStatus().name())).append(" |\n");
                }
                table.append("\nHiển thị ").append(Math.min(20, rows.size())).append("/").append(rows.size()).append(" hướng. Chưa có điểm không đồng nghĩa với điểm 0.\n");
            }
            default -> throw new IllegalArgumentException("Unknown report section");
        }
        if (section.equals("matrix") || verificationGapId != null) {
            var evidence = new LinkedHashMap<String, Map<String, String>>();
            sources.values().stream()
                    .sorted(Comparator.comparing(citation -> !verificationEvidence.containsKey(citation.source().id())))
                    .limit(50).forEach(citation -> {
                var item = citation.source();
                var reference = citation.reference();
                evidence.put(reference.label(), Map.of("paper", cell(reference.title()), "field", cell(item.field()),
                        "claim", cell(reference.claim()), "quote", cell(reference.quote()), "location", cell(item.location()),
                        "status", cell(Objects.toString(item.verificationStatus(), null))));
            });
            var reportContext = new LinkedHashMap<String, Object>();
            reportContext.put("rows", context);
            reportContext.put("evidence", evidence);
            if (verificationTarget != null) reportContext.put("verification_target", cell(verificationTarget));
            return new Snapshot(table.toString(), json.writeValueAsString(reportContext), gapReferences,
                    sources.values().stream().map(CitedEvidence::reference).toList(), codeMode);
        }
        if (!sources.isEmpty()) {
            table.append("\n### Nguồn và bằng chứng đã lưu\n");
            sources.values().stream().limit(50).forEach(citation -> {
                var e = citation.source();
                table.append("\n- **").append(citation.reference().label()).append("** — ").append(cell(e.paperTitle()));
                if (e.claim() != null) {
                    table.append(" — Nhận xét AI: ").append(cell(e.claim()));
                    if (e.quote() != null) table.append(" — Trích nguyên văn từ tóm tắt: ").append(cell(e.quote()));
                } else {
                    table.append(": ").append(cell(e.text())).append(" — ").append(cell(e.location()));
                }
                table.append(" — ").append(cell(Objects.toString(e.verificationStatus(), null)));
                String url = citation.reference().url();
                if (url != null) table.append(" — [Nguồn](").append(url).append(")");
            });
            table.append("\n\nHiển thị ").append(Math.min(50, sources.size())).append("/").append(sources.size()).append(" mục bằng chứng.\n");
        }
        return new Snapshot(table.toString(), json.writeValueAsString(context), gapReferences, null, null);
    }

    private static String score(Integer value) { return value == null ? "Chưa đánh giá" : value.toString(); }

    private static void appendSelectedBenchmark(StringBuilder table, LiteratureSearch search, String name) {
        var baselines = search.getBenchmarkBaselines();
        if (name.equals(search.getBenchmarkName())
                || (search.isBenchmarkSearch() && search.getSearchPurpose() == com.seapp.enums.SearchPurpose.EVIDENCE_SEARCH
                && name.equals(search.getQueryText()))) {
            table.append("\n\nBenchmark đang so sánh: ").append(cell(name)).append(".\n");
            return;
        }
        var sota = search.getBenchmarkSota();
        var legacy = sota == null ? List.<BenchmarkSota>of() : sota.stream()
                .filter(item -> name.equals(item.benchmark())).toList();
        if (baselines != null) {
            var selected = baselines.stream().filter(item -> name.equals(item.benchmark())).toList();
            if (!selected.isEmpty()) {
                appendBenchmarkBaselines(table, selected);
                return;
            }
            if (!legacy.isEmpty()) {
                appendBenchmarkBaselines(table, List.of(new BenchmarkBaseline(name, legacy.getFirst().task(), List.of())));
                return;
            }
        } else if (!legacy.isEmpty()) {
            appendBenchmarkSota(table, legacy);
            return;
        }
        throw new ResourceNotFoundException("Không tìm thấy benchmark trong lượt tìm đã chọn.");
    }

    private static void appendBenchmarkBaselines(StringBuilder table, List<BenchmarkBaseline> baselines) {
        if (baselines == null || baselines.isEmpty()) return;
        table.append("\n\n### Kết quả baseline theo benchmark\n");
        for (var benchmark : baselines) {
            table.append("\n**").append(cell(benchmark.benchmark())).append("** · ").append(cell(benchmark.task()))
                    .append("\n\n");
            if (benchmark.results() == null || benchmark.results().isEmpty()) {
                table.append("Chưa xác minh được kết quả baseline.\n");
                continue;
            }
            table.append("| Model | Metric | Split | Protocol | Điểm | Nguồn và bằng chứng |\n")
                    .append("| --- | --- | --- | --- | ---: | --- |\n");
            for (var item : benchmark.results()) {
                table.append("| ").append(cell(item.model())).append(" | ").append(cell(item.metric()))
                        .append(" | ").append(cell(item.split())).append(" | ").append(cell(item.protocol()))
                        .append(" | ").append(cell(item.score()));
                if ("%".equals(item.unit())) table.append("%");
                else if (item.unit() != null && !item.unit().isBlank() && !"number".equals(item.unit())) {
                    table.append(" ").append(cell(item.unit()));
                }
                table.append(" | ").append(paperLink(item.paperTitle(), item.sourceUrl()));
                if (item.table() != null && !item.table().isBlank()) table.append(" · ").append(cell(item.table()));
                if (item.page() != null) table.append(" · tr. ").append(item.page());
                if (item.quote() != null && !item.quote().isBlank()) table.append(" · ").append(cell(item.quote()));
                if (item.protocolSourceUrls() != null) {
                    for (int i = 0; i < item.protocolSourceUrls().size(); i++) {
                        table.append(" · ").append(paperLink("Nguồn đánh giá " + (i + 1), item.protocolSourceUrls().get(i)));
                    }
                }
                table.append(" |\n");
            }
        }
    }

    private static void appendBenchmarkSota(StringBuilder table, List<BenchmarkSota> snapshots) {
        if (snapshots.isEmpty()) return;
        table.append("\n### Kết quả benchmark đã lưu từ M3\n");
        for (var benchmark : snapshots) {
            table.append("\n**").append(cell(benchmark.benchmark())).append("** · ").append(cell(benchmark.task()))
                    .append("\n\nBài giới thiệu benchmark — ").append(paperLink(benchmark.originTitle(), benchmark.originUrl()));
            if (benchmark.windows() != null && !benchmark.windows().isEmpty()) {
                table.append("\n\nCác khoảng tìm kiếm — ").append(benchmark.windows().stream()
                        .map(window -> cell(window.start()) + " đến " + cell(window.end()))
                        .collect(Collectors.joining(", ")));
            }
            if (benchmark.visualObservations() != null && !benchmark.visualObservations().isEmpty()) {
                table.append("\n\n**Quan sát từ PDF cần xác minh**\n");
                for (var item : benchmark.visualObservations()) {
                    table.append("\n- ").append(cell(item.model())).append(" · ").append(cell(item.metric())).append(" ")
                            .append(cell(item.score())).append("%".equals(item.unit()) ? "%" : "")
                            .append(" · ").append(paperLink(item.paperTitle(), item.sourceUrl()))
                            .append(" (tr. ").append(item.page()).append(")");
                    if (item.protocol() != null && !item.protocol().isBlank()) {
                        table.append(" · ").append(cell(item.protocol()));
                    }
                }
            }
            if (!"found".equals(benchmark.status())) {
                table.append("\n\nM3 chưa xác minh được kết quả dẫn đầu trong phạm vi tìm kiếm.\n");
                continue;
            }
            boolean leaderboardDates = benchmark.results().stream().anyMatch(item -> item.submissionMonth() != null);
            if (leaderboardDates) {
                table.append("\n\nXếp hạng theo tháng nộp trên bảng xếp hạng, xét các khoảng tìm kiếm ở trên.");
            } else if ("leaderboard".equals(benchmark.rankingScope())) {
                table.append("\n\nXếp hạng theo số liệu từ bảng xếp hạng chính thức.");
            } else if ("all_windows".equals(benchmark.rankingScope())) {
                table.append("\n\nXếp hạng qua các khoảng thời gian đã tìm.");
            } else {
                table.append("\n\nXếp hạng trong cửa sổ gần nhất có kết quả xác minh được.");
            }
            table.append(" Mỗi metric, split, protocol và đơn vị có xếp hạng riêng.");
            if (benchmark.partial()) table.append(" Bảng chỉ gồm các điểm đã xác minh.");
            table.append("\n\n| Hạng | Model | Split | Metric | Protocol | Điểm | Nguồn và bằng chứng |\n")
                    .append("| ---: | --- | --- | --- | --- | ---: | --- |\n");
            for (var item : benchmark.results()) {
                table.append("| ").append(item.rank() > 0 ? item.rank() : "—")
                        .append(" | ").append(cell(item.model())).append(" | ").append(cell(item.split()))
                        .append(" | ").append(cell(item.metric())).append(" | ").append(cell(item.protocol()))
                        .append(" | ").append(cell(item.score())).append("%".equals(item.unit()) ? "%" : "")
                        .append(" | ").append(paperLink(item.paperTitle(), item.sourceUrl())).append(" (");
                if (item.submissionMonth() != null) {
                    table.append("nộp bảng xếp hạng ").append(cell(item.submissionMonth()));
                } else if (item.publicationDate() == null && "leaderboard".equals(benchmark.rankingScope())) {
                    table.append("bảng xếp hạng");
                } else {
                    table.append(cell(item.publicationDate()));
                }
                if (item.page() != null) table.append(", tr. ").append(item.page());
                if (item.citesOrigin()) table.append(", trích dẫn bài gốc");
                table.append("). ").append(cell(item.quote()));
                if (item.protocolSourceUrls() != null && !item.protocolSourceUrls().isEmpty()) {
                    table.append(" (").append(java.util.stream.IntStream.range(0, item.protocolSourceUrls().size())
                            .mapToObj(i -> paperLink("Nguồn đánh giá " + (i + 1), item.protocolSourceUrls().get(i)))
                            .collect(Collectors.joining(", "))).append(")");
                }
                table.append(" | \n");
            }
        }
    }

    private static String paperLink(String title, String rawUrl) {
        String url = sourceUrl(rawUrl);
        return url == null ? cell(title) : "[" + cell(title) + "](<" + url + ">)";
    }

    private static ReportEvidenceReference cite(Map<UUID, CitedEvidence> sources, EvidenceDto evidence, String analysisClaim) {
        return sources.computeIfAbsent(evidence.id(), id -> {
            String label = "E" + (sources.size() + 1);
            String title = evidence.paperTitle();
            if (title == null || title.isBlank()) title = "Không rõ tên nguồn";
            String claim = evidence.claim() == null ? analysisClaim : evidence.claim();
            String quote = evidence.claim() == null ? evidence.text() : evidence.quote();
            return new CitedEvidence(evidence, new ReportEvidenceReference(label, title,
                    claim == null || claim.isBlank() ? null : claim, quote,
                    paperSourceUrl(evidence.doi(), evidence.sourceUrl())));
        }).reference();
    }

    private static String citationLinks(List<ReportEvidenceReference> references) {
        if (references == null || references.isEmpty()) return "";
        var links = new StringBuilder();
        for (var reference : references) {
            links.append("[").append(reference.label()).append("]: #report-evidence-").append(reference.label()).append("\n");
        }
        return links.append("\n").toString();
    }

    static String cell(String value) {
        if (value == null || value.isBlank()) return "Chưa được báo cáo";
        if (value.length() > 2000) value = value.substring(0, 2000) + "… [rút gọn]";
        return value.replace("\\", "\\\\").replace("|", "\\|").replace("\r", " ").replace("\n", " / ")
                .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
                .replace("[", "\\[").replace("]", "\\]").replace("*", "\\*").replace("_", "\\_").replace("`", "\\`");
    }

    static String sourceUrl(String url) {
        if (url == null) return null;
        try {
            var uri = URI.create(url);
            String scheme = uri.getScheme();
            if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) return null;
            if (uri.getHost() == null || uri.getUserInfo() != null) return null;
            return uri.toASCIIString().replace("(", "%28").replace(")", "%29");
        } catch (IllegalArgumentException e) { return null; }
    }

    private static String paperSourceUrl(String doi, String url) {
        String doiUrl = doi == null || doi.isBlank() ? null : sourceUrl("https://doi.org/" + doi);
        return doiUrl == null ? sourceUrl(url) : doiUrl;
    }
}
