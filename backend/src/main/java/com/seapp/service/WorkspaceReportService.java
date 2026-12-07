package com.seapp.service;

import java.net.URI;
import java.time.Instant;
import java.util.*;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import com.fasterxml.jackson.annotation.JsonInclude;
import com.seapp.client.ClarificationClient;
import com.seapp.dto.BenchmarkBaseline;
import com.seapp.dto.gap.GapDto;
import com.seapp.dto.gap.GapReference;
import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.dto.paper.ReportEvidenceReference;
import com.seapp.dto.verification.GapVerificationReportResponse;
import com.seapp.dto.verification.ReportPaperDto;
import com.seapp.entity.WorkspaceChatTurn;
import com.seapp.exception.ApiException;
import com.seapp.exception.ErrorCode;
import com.seapp.exception.ResourceNotFoundException;
import com.seapp.repository.ProjectPaperRepository;
import com.seapp.repository.WorkspaceChatTurnRepository;
import com.seapp.enums.RelevanceStatus;
import jakarta.persistence.EntityManager;
import jakarta.persistence.LockModeType;
import lombok.RequiredArgsConstructor;
import tools.jackson.databind.ObjectMapper;

@Service
@RequiredArgsConstructor
public class WorkspaceReportService {
    private static final String AUTOMATIC_PAPER_SEARCH = "Tự động tìm bài sau khi xác nhận hồ sơ";
    private final ProjectAccessService access;
    private final PaperService papers;
    private final LiteratureSearchService literature;
    private final ProjectPaperRepository selections;
    private final GapDiscoveryService gaps;
    private final GapVerificationService verification;
    private final WorkspaceChatTurnRepository turns;
    private final ClarificationClient ai;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    private final EntityManager em;

    public record Turn(UUID id, String userText, String text, String section, Instant createdAt,
                       List<GapReference> gapReferences,
                       @JsonInclude(JsonInclude.Include.NON_NULL) List<ReportEvidenceReference> evidenceReferences,
                       @JsonInclude(JsonInclude.Include.NON_NULL) String keyFindings) {
        static Turn of(WorkspaceChatTurn t) {
            var references = t.getEvidenceReferences();
            return new Turn(t.getId(), t.getUserText(), t.getResponseText(), t.getSection(), t.getCreatedAt(),
                    t.getGapReferences(), references == null ? null : List.copyOf(references), t.getKeyFindings());
        }
    }
    private record Snapshot(String table, String context, List<GapReference> gapReferences,
                            List<ReportEvidenceReference> evidenceReferences) { }
    private record CitedEvidence(EvidenceDto source, ReportEvidenceReference reference) { }
    public record Prepared(Turn existing, Snapshot snapshot) { }
    public record PaperReport(Turn existing, String table) { }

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
        var prepared = prepareReport(userId, projectId, requestId, text, section, verificationGapId, verificationSnapshotId);
        return finishReport(userId, projectId, requestId, text, section, executionNote, prepared, null);
    }

    public Prepared prepareReport(UUID userId, UUID projectId, UUID requestId, String text, String section,
                                  UUID verificationGapId, UUID verificationSnapshotId) {
        return tx.execute(s -> {
            access.requireOwned(userId, projectId);
            var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
            return existing.isPresent() ? new Prepared(replay(existing.get(), text, section), null)
                    : new Prepared(null, snapshot(userId, projectId, section, verificationGapId, verificationSnapshotId));
        });
    }

    public Turn finishReport(UUID userId, UUID projectId, UUID requestId, String text, String section,
                             String executionNote, Prepared prepared, Consumer<String> onText) {
        if (prepared.existing() != null) return prepared.existing();
        var snapshot = prepared.snapshot();
        boolean comparison = section.equals("matrix");
        String analysis;
        try {
            // No database connection or row lock spans the model call.
            var body = json.createObjectNode().put("question", text).put("section", section)
                    .put("snapshot", snapshot.table()).put("context", snapshot.context()).put("execution_note", executionNote);
            if (comparison) body.put("key_findings", true);
            if (onText == null) {
                var response = ai.report(projectId, body);
                analysis = response == null ? "" : response.path("analysis").asText("");
            } else {
                analysis = ai.streamResearchReport(projectId, body, json, onText);
            }
            if (analysis.isBlank()) throw new RestClientException("Empty report");
        } catch (RestClientException | tools.jackson.core.JacksonException e) {
            analysis = comparison ? "Key findings could not be generated. The cited table is available above."
                    : "Chưa tạo được phần nhận xét AI. Bảng dưới đây là dữ liệu đã lưu; không tự chạy lại thao tác phân tích.";
        }
        if (snapshot.evidenceReferences() != null) {
            analysis = analysis.replaceAll("(\\[E[1-9]\\d*\\])(?=\\[E[1-9]\\d*\\])", "$1 ");
        }
        String links = citationLinks(snapshot.evidenceReferences());
        String content = "## " + switch (section) {
            case "matrix" -> "So sánh các bài báo";
            case "gaps" -> "Khoảng trống nghiên cứu";
            case "directions" -> "Hướng nghiên cứu";
            default -> throw new IllegalArgumentException("Unknown report section");
        } + "\n\n" + links + (comparison
                ? snapshot.table() + "\n\n### Key findings\n\n" + analysis
                : analysis + "\n\n" + snapshot.table())
                + "\n\n> Bảng là ảnh chụp dữ liệu tại thời điểm trả lời. Nhận xét AI không thay thế việc kiểm tra nguồn."
                + (executionNote.isBlank() ? "" : "\n\nKết quả thao tác: " + executionNote);
        return save(userId, projectId, requestId, text, section, content,
                 snapshot.gapReferences(), snapshot.evidenceReferences(), comparison ? links + analysis : null);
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
        return save(userId, projectId, requestId, text, "papers", content, null, null, null);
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
                      List<GapReference> gapReferences, List<ReportEvidenceReference> evidenceReferences, String keyFindings) {
        return tx.execute(s -> {
            var project = access.requireOwned(userId, projectId);
            em.lock(project, LockModeType.PESSIMISTIC_WRITE);
            var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
            if (existing.isPresent()) return replay(existing.get(), text, section);
            return Turn.of(turns.saveAndFlush(WorkspaceChatTurn.builder().project(project).requestId(requestId)
                    .userText(text).section(section).responseText(content).gapReferences(gapReferences)
                     .evidenceReferences(evidenceReferences).keyFindings(keyFindings)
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
    private Snapshot snapshot(UUID userId, UUID projectId, String section, UUID verificationGapId, UUID verificationSnapshotId) {
        if (verificationGapId != null && !section.equals("gaps")) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Chỉ dùng mã khoảng trống cho báo cáo kiểm chứng.");
        }
        if (verificationGapId == null && verificationSnapshotId != null) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "Cần mã khoảng trống cho lượt kiểm chứng.");
        }
        List<GapReference> gapReferences = null;
        String verificationTarget = null;
        var verificationEvidence = new HashMap<UUID, String>();
        var sources = new LinkedHashMap<UUID, CitedEvidence>();
        var table = new StringBuilder();
        var context = new ArrayList<Map<String, String>>();
        switch (section) {
            case "matrix" -> {
                var selected = selections.findAllByProject(projectId).stream()
                        .filter(p -> p.getRelevanceStatus() == RelevanceStatus.SELECTED)
                        .map(p -> p.getPaper().getId()).collect(Collectors.toSet());
                var rows = papers.matrix(userId, projectId, null).rows().stream()
                        .filter(r -> r.analyzed() && (selected.isEmpty() || selected.contains(r.paper().id()))).toList();
                table.append("| Bài báo | Phương pháp | Dữ liệu | Kết quả | Hạn chế |\n| --- | --- | --- | --- | --- |\n");
                for (var row : rows.stream().limit(20).toList()) {
                    var fields = new LinkedHashMap<String, String>();
                    fields.put("paper", cell(row.paper().title()));
                    String scope = row.analysisScope() == null ? row.paper().evidenceLevel() : row.analysisScope().name();
                    fields.put("source_scope", cell(scope));
                    row.cells().forEach((key, value) -> {
                        if (value.reported() && value.evidence() != null && !value.evidence().isEmpty()) {
                            fields.put(key, cell(value.value()));
                        }
                    });
                    context.add(fields);
                    String title = cell(row.paper().title());
                    String url = paperSourceUrl(row.paper().doi(), row.paper().sourceUrl());
                    table.append("| ").append(url == null ? title : "[" + title + "](<" + url + ">)")
                             .append(" (").append(cell(scope)).append(") | ");
                    for (String field : List.of("methodology", "dataset_or_sample", "main_findings", "limitations")) {
                        AnalysisFieldDto value = row.cells().get(field);
                        if (value != null && value.reported() && value.evidence() != null && !value.evidence().isEmpty()) {
                            table.append(cell(value.value()));
                            value.evidence().forEach(e -> table.append(" [")
                                    .append(cite(sources, e, value.value()).label()).append("]"));
                        } else {
                            table.append(value != null && value.reported() ? "No source quote"
                                    : "ABSTRACT".equals(scope) ? "Not found in abstract" : cell(null));
                        }
                        table.append(" | ");
                    }
                    table.append("\n");
                }
                table.append("\nHiển thị ").append(Math.min(20, rows.size())).append("/").append(rows.size()).append(" bài đã phân tích.\n");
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
                    sources.values().stream().map(CitedEvidence::reference).toList());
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
        return new Snapshot(table.toString(), json.writeValueAsString(context), gapReferences, null);
    }

    private static String score(Integer value) { return value == null ? "Chưa đánh giá" : value.toString(); }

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
                     paperSourceUrl(evidence.doi(), evidence.sourceUrl()), null, evidence.location(), evidence.id()));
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
