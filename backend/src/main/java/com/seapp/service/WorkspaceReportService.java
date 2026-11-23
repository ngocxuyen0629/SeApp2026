package com.seapp.service;

import java.net.URI;
import java.time.Instant;
import java.util.*;
import java.util.function.Consumer;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.web.client.RestClientException;
import com.seapp.client.ClarificationClient;
import com.seapp.dto.gap.GapReference;
import com.seapp.dto.paper.AnalysisFieldDto;
import com.seapp.dto.paper.EvidenceDto;
import com.seapp.entity.WorkspaceChatTurn;
import com.seapp.entity.LiteratureSearch;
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
    private final WorkspaceChatTurnRepository turns;
    private final ClarificationClient ai;
    private final ObjectMapper json;
    private final TransactionTemplate tx;
    private final EntityManager em;

    public record Turn(UUID id, String userText, String text, String section, Instant createdAt,
                       List<GapReference> gapReferences) {
        static Turn of(WorkspaceChatTurn t) {
            return new Turn(t.getId(), t.getUserText(), t.getResponseText(), t.getSection(), t.getCreatedAt(), t.getGapReferences());
        }
    }
    private record Snapshot(String table, String context, List<GapReference> gapReferences) { }
    public record Prepared(Turn existing, Snapshot snapshot) { }
    public record PaperReport(Turn existing, String table) { }

    public List<Turn> messages(UUID userId, UUID projectId) {
        return tx.execute(s -> {
            access.requireOwned(userId, projectId);
            return turns.findByProjectIdOrderByCreatedAtAscIdAsc(projectId).stream().map(Turn::of).toList();
        });
    }

    public Turn reply(UUID userId, UUID projectId, UUID requestId, String text, String section, String executionNote) {
        var prepared = prepareReport(userId, projectId, requestId, text, section);
        return finishReport(userId, projectId, requestId, text, section, executionNote, prepared, null);
    }

    public Prepared prepareReport(UUID userId, UUID projectId, UUID requestId, String text, String section) {
        return tx.execute(s -> {
            access.requireOwned(userId, projectId);
            var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
            return existing.isPresent() ? new Prepared(replay(existing.get(), text, section), null)
                    : new Prepared(null, snapshot(userId, projectId, section));
        });
    }

    public Turn finishReport(UUID userId, UUID projectId, UUID requestId, String text, String section,
                             String executionNote, Prepared prepared, Consumer<String> onText) {
        if (prepared.existing() != null) return prepared.existing();
        String analysis;
        try {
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
        String content = "## " + switch (section) {
            case "matrix" -> "So sánh các bài báo";
            case "gaps" -> "Khoảng trống nghiên cứu";
            case "directions" -> "Hướng nghiên cứu";
            default -> throw new IllegalArgumentException("Unknown report section");
        } + "\n\n" + analysis + "\n\n" + prepared.snapshot().table()
                + "\n\n> Bảng là ảnh chụp dữ liệu tại thời điểm trả lời. Nhận xét AI không thay thế việc kiểm tra nguồn."
                + (executionNote.isBlank() ? "" : "\n\nKết quả thao tác: " + executionNote);
        return save(userId, projectId, requestId, text, section, content, prepared.snapshot().gapReferences());
    }

    public PaperReport preparePaperReport(UUID userId, UUID projectId, UUID requestId, String text, UUID searchId) {
        access.requireOwned(userId, projectId);
        var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
        if (existing.isPresent()) return new PaperReport(replay(existing.get(), text, "papers"), null);

        var search = literature.getById(userId, searchId);
        if (!projectId.equals(search.projectId())) throw new ResourceNotFoundException("Literature search not found");
        if (search.results().isEmpty()) return new PaperReport(null, "OpenAlex chưa trả về bài báo phù hợp.");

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
        return save(userId, projectId, requestId, text, "papers", content, null);
    }

    public Turn finishAutomaticPaperReport(UUID userId, UUID projectId, UUID searchId, String query, int count,
                                           PaperReport prepared, Consumer<String> onText) {
        if (prepared.existing() != null) return prepared.existing();
        String note = "Đã tìm theo truy vấn “" + query + "”. Có " + count + " bài báo từ lượt tìm này.";
        return tx.execute(status -> {
            em.find(LiteratureSearch.class, searchId, LockModeType.PESSIMISTIC_WRITE);
            var existing = turns.findByProjectIdAndRequestId(projectId, searchId);
            if (existing.isPresent()) return replay(existing.get(), "", "papers");
            return finishPaperReport(userId, projectId, searchId, "", note, prepared, onText);
        });
    }

    private Turn save(UUID userId, UUID projectId, UUID requestId, String text, String section, String content,
                      List<GapReference> gapReferences) {
        return tx.execute(s -> {
            var project = access.requireOwned(userId, projectId);
            em.lock(project, LockModeType.PESSIMISTIC_WRITE);
            var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
            if (existing.isPresent()) return replay(existing.get(), text, section);
            return Turn.of(turns.saveAndFlush(WorkspaceChatTurn.builder().project(project).requestId(requestId)
                    .userText(text).section(section).responseText(content).gapReferences(gapReferences)
                    .createdAt(Instant.now().truncatedTo(java.time.temporal.ChronoUnit.MICROS)).build()));
        });
    }

    private Turn replay(WorkspaceChatTurn turn, String text, String section) {
        if (!turn.getUserText().equals(text) || !turn.getSection().equals(section)) {
            throw new ApiException(ErrorCode.CONFLICT, "Mã yêu cầu đã được dùng cho nội dung khác.", HttpStatus.CONFLICT);
        }
        return Turn.of(turn);
    }

    // shortcut: snapshots show 20 rows and 50 quotes with explicit counts; add paging for larger chat reports.
    private Snapshot snapshot(UUID userId, UUID projectId, String section) {
        List<GapReference> gapReferences = null;
        var sources = new LinkedHashMap<UUID, EvidenceDto>();
        var table = new StringBuilder();
        var context = new ArrayList<Map<String, String>>();
        switch (section) {
            case "matrix" -> {
                var selected = new HashSet<UUID>();
                selections.findAllByProject(projectId).stream().filter(p -> p.getRelevanceStatus() == RelevanceStatus.SELECTED)
                        .forEach(p -> selected.add(p.getPaper().getId()));
                var rows = papers.matrix(userId, projectId, null).rows().stream()
                        .filter(r -> r.analyzed() && (selected.isEmpty() || selected.contains(r.paper().id()))).toList();
                table.append("| Bài báo | Phương pháp | Dữ liệu | Kết quả | Hạn chế |\n| --- | --- | --- | --- | --- |\n");
                for (var row : rows.stream().limit(20).toList()) {
                    var fields = new LinkedHashMap<String, String>();
                    fields.put("paper", cell(row.paper().title()));
                    row.cells().forEach((key, value) -> fields.put(key, cell(value.reported() ? value.value() : null)));
                    context.add(fields);
                    table.append("| ").append(cell(row.paper().title())).append(" (").append(cell(row.paper().evidenceLevel())).append(") | ");
                    for (String field : List.of("methodology", "dataset_or_sample", "main_findings", "limitations")) {
                        AnalysisFieldDto value = row.cells().get(field);
                        table.append(cell(value != null && value.reported() ? value.value() : null));
                        if (value != null && value.reported() && value.evidence() != null) value.evidence().forEach(e -> {
                            table.append(" [").append(reference(sources, e)).append("]");
                        });
                        table.append(" | ");
                    }
                    table.append("\n");
                }
                table.append("\nHiển thị ").append(Math.min(20, rows.size())).append("/").append(rows.size()).append(" bài đã phân tích.\n");
                for (var row : rows.stream().limit(20).toList()) {
                    table.append("\n- ").append(cell(row.paper().title()));
                    String url = sourceUrl(row.paper().doi() == null ? row.paper().sourceUrl() : "https://doi.org/" + row.paper().doi());
                    if (url != null) table.append(" — [Bài gốc](").append(url).append(")");
                }
            }
            case "gaps" -> {
                var rows = gaps.list(userId, projectId);
                var displayed = rows.stream().limit(20).toList();
                gapReferences = displayed.stream().map(gap -> new GapReference(gap.id(), gap.title())).toList();
                table.append("| # | Khoảng trống | Loại / xuất xứ | Trạng thái | Căn cứ |\n| --- | --- | --- | --- | --- |\n");
                int position = 0;
                for (var gap : displayed) {
                    context.add(Map.of("gap", cell(gap.title()), "description", cell(gap.description()),
                            "reasoning", cell(gap.reasoningSummary()), "limitations", cell(String.join("; ", gap.knownLimitations()))));
                    table.append("| ").append(++position).append(" | ").append(cell(gap.title())).append(" | ").append(cell(gap.gapType() + " / " + gap.claimOrigin()))
                            .append(" | ").append(cell(gap.verificationStatus().name())).append(" | ").append(cell(gap.reasoningSummary()));
                    for (var link : gap.evidenceLinks()) {
                        try { table.append(" [").append(reference(sources, papers.evidence(userId, projectId, link.evidenceId()))).append("]"); }
                        catch (ResourceNotFoundException ignored) { table.append(" (nguồn hiện không khả dụng)"); }
                    }
                    table.append(" |\n");
                }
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
        if (!sources.isEmpty()) {
            table.append("\n### Trích dẫn đã lưu\n");
            sources.values().stream().limit(50).forEach(e -> {
                table.append("\n- **").append(reference(sources, e)).append("** (`").append(e.id()).append("`) — ").append(cell(e.paperTitle())).append(": ")
                        .append(cell(e.text())).append(" — ").append(cell(e.location())).append(" — ")
                        .append(cell(e.verificationStatus() == null ? null : e.verificationStatus().name()));
                String url = sourceUrl(e.doi() == null ? e.sourceUrl() : "https://doi.org/" + e.doi());
                if (url != null) table.append(" — [Nguồn](").append(url).append(")");
            });
            table.append("\n\nHiển thị ").append(Math.min(50, sources.size())).append("/").append(sources.size()).append(" trích dẫn.\n");
        }
        return new Snapshot(table.toString(), json.writeValueAsString(context), gapReferences);
    }

    private static String score(Integer value) { return value == null ? "Chưa đánh giá" : value.toString(); }

    private static String reference(LinkedHashMap<UUID, EvidenceDto> sources, EvidenceDto evidence) {
        sources.putIfAbsent(evidence.id(), evidence);
        return "E" + (new ArrayList<>(sources.keySet()).indexOf(evidence.id()) + 1);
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
            if (!Set.of("https", "http").contains(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) return null;
            return uri.toASCIIString().replace("(", "%28").replace(")", "%29");
        } catch (IllegalArgumentException e) { return null; }
    }
}
