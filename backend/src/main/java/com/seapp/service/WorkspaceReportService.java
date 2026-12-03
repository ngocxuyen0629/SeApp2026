package com.seapp.service;

import java.net.URI;
import java.time.Instant;
import java.util.*;
import java.util.function.Consumer;
import java.util.stream.Collectors;
import java.util.stream.Stream;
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
import com.seapp.dto.LiteratureSearchResponse;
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
    // Sent to the AI service as the question of an automatic search; left unchanged (AI request data).
    private static final String AUTOMATIC_PAPER_SEARCH = "Tự động tìm bài sau khi xác nhận hồ sơ";
    private static final String AUTOMATIC_PAPER_SEARCH_TITLE = "Automatic paper search after confirming the profile";
    private static final int MAX_RANKED_COMPARE_PAPERS = 20;
    private static final int MAX_VERIFIED_COMPARE_PAPERS = 200;
    private final ProjectAccessService access;
    private final PaperService papers;
    private final LiteratureSearchService literature;
    private final LiteratureSearchRepository searches;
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
    private record CodeModeInput(String benchmark, List<CodeModePaper> papers, List<CodeModePaper> verifiedPapers,
                                 String baselineTable) { }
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
            analysis = "AI commentary could not be generated. The table below is saved data; the analysis was not rerun.";
        }
        if (snapshot.evidenceReferences() != null) {
            analysis = analysis.replaceAll("(\\[E[1-9]\\d*\\])(?=\\[E[1-9]\\d*\\])", "$1 ");
        }
        String content = "## " + switch (section) {
            case "matrix" -> "Compare papers";
            case "gaps" -> "Research gaps";
            case "directions" -> "Research directions";
            default -> throw new IllegalArgumentException("Unknown report section");
        } + "\n\n" + citationLinks(snapshot.evidenceReferences()) + analysis + "\n\n" + snapshot.table()
                + "\n\n> The table is a snapshot of the data at the time of this reply. AI commentary does not replace checking the sources."
                + (executionNote.isBlank() ? "" : "\n\nAction result: " + executionNote);
        return save(userId, projectId, requestId, text, section, content,
                snapshot.gapReferences(), snapshot.evidenceReferences());
    }

    private CodeModeReport compareWithCodeMode(String text, CodeModeInput input) {
        try {
            var result = ai.compareCodeMode(json.valueToTree(Map.of(
                    "question", text.isBlank() ? "/compare" : text, "benchmark", input.benchmark(),
                    "papers", input.papers(), "verified_papers", input.verifiedPapers())));
            if (result == null) return null;
            var report = result.path("report");
            var analysis = report.path("analysis").asText("");
            var table = report.path("table").asText("");
            if (analysis.isBlank() || table.isBlank() || !report.path("sources").isObject()) return null;
            var papersById = Stream.concat(input.papers().stream(), input.verifiedPapers().stream())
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

    private List<CodeModePaper> codeModePapers(LiteratureSearchResponse search, Set<String> excluded, int limit) {
        return search.results().stream().map(result -> result.paper())
                .filter(paper -> (paper.doi() != null || paper.sourceUrl() != null)
                        && !excluded.contains(paper.id().toString()))
                .limit(limit)
                .map(paper -> new CodeModePaper(paper.id().toString(), paper.title(), paper.doi(), paper.sourceUrl()))
                .toList();
    }

    public PaperReport preparePaperReport(UUID userId, UUID projectId, UUID requestId, String text, UUID searchId) {
        access.requireOwned(userId, projectId);
        var existing = turns.findByProjectIdAndRequestId(projectId, requestId);
        if (existing.isPresent()) return new PaperReport(replay(existing.get(), text, "papers"), null);

        var search = literature.getById(userId, searchId);
        if (!projectId.equals(search.projectId())) throw new ResourceNotFoundException("Literature search not found");
        if (search.results().isEmpty()) {
            var table = new StringBuilder(
                    "The ranked list has no papers yet. Open the Papers tab to review any screened candidates.");
            appendBenchmarkBaselines(table, search.benchmarkBaselines());
            return new PaperReport(null, table.toString());
        }

        var table = new StringBuilder("| Paper | Year | Citations | Venue | Source |\n| --- | --- | ---: | --- | --- |\n");
        search.results().stream().limit(20).forEach(result -> {
            var paper = result.paper();
            String url = sourceUrl(paper.sourceUrl());
            if (url == null && paper.doi() != null) url = sourceUrl("https://doi.org/" + paper.doi());
            String source = url == null ? cell(paper.sourceProvider()) : "[Open source](" + url + ")";
            table.append("| ").append(cell(paper.title()))
                    .append(" | ").append(cell(Objects.toString(paper.publicationYear(), null)))
                    .append(" | ").append(cell(Objects.toString(result.citationCount(), null)))
                    .append(" | ").append(cell(paper.publicationVenue()))
                    .append(" | ").append(source).append(" |\n");
        });
        table.append("\nShowing ").append(Math.min(20, search.results().size()))
                .append("/").append(search.results().size()).append(" papers from this search.");
        long withoutAbstract = search.results().stream().filter(result ->
                result.paper().abstractText() == null || result.paper().abstractText().isBlank()).count();
        if (withoutAbstract > 0) {
            table.append(" Across this search, ").append(withoutAbstract).append(" papers have no abstract in the index.");
        }
        table.append(" Check the language and peer-review status at the original source before selecting papers.");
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
            summary = "The AI summary could not be generated. The search results are recorded below.";
        }
        String title = text.isEmpty() ? AUTOMATIC_PAPER_SEARCH_TITLE : "Paper search results";
        String content = "## " + title + "\n\n" + summary + "\n\n" + report.table() + "\n\n" + cell(executionNote);
        return save(userId, projectId, requestId, text, "papers", content, null, null);
    }

    public Turn finishAutomaticPaperReport(UUID userId, UUID projectId, UUID searchId, String query, int count,
                                           PaperReport prepared, Consumer<String> onText) {
        if (prepared.existing() != null) return prepared.existing();
        String note = "Searched for “" + query + "”. Found " + count + " papers in this search.";
        return tx.execute(status -> {
            em.find(LiteratureSearch.class, searchId, LockModeType.PESSIMISTIC_WRITE);
            var existing = turns.findByProjectIdAndRequestId(projectId, searchId);
            if (existing.isPresent()) return replay(existing.get(), "", "papers");
            return finishPaperReport(userId, projectId, searchId, "", note, prepared, onText);
        });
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
            throw new ApiException(ErrorCode.CONFLICT, "This request ID was already used for different content.", HttpStatus.CONFLICT);
        }
        return Turn.of(turn);
    }

    // shortcut: snapshots show 20 rows and the writer sees 50 sources; add paging for larger chat reports.
    private Snapshot snapshot(UUID userId, UUID projectId, String section, UUID verificationGapId, UUID verificationSnapshotId,
                              BenchmarkSelection benchmarkSelection) {
        if (benchmarkSelection != null && !section.equals("matrix")) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "A benchmark search can only be used in a Compare papers report.");
        }
        if (verificationGapId != null && !section.equals("gaps")) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "A gap ID can only be used in a gap validation report.");
        }
        if (verificationGapId == null && verificationSnapshotId != null) {
            throw new ApiException(ErrorCode.INVALID_REQUEST, "A gap ID is required for this validation run.");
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
                var selected = new HashSet<UUID>();
                selections.findAllByProject(projectId).stream().filter(p -> p.getRelevanceStatus() == RelevanceStatus.SELECTED)
                        .forEach(p -> selected.add(p.getPaper().getId()));
                var rows = papers.matrix(userId, projectId, null).rows().stream()
                        .filter(r -> r.analyzed() && (selected.isEmpty() || selected.contains(r.paper().id()))).toList();
                table.append("| Paper | Method | Data | Findings | Limitations |\n| --- | --- | --- | --- | --- |\n");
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
                table.append("\nShowing ").append(Math.min(20, rows.size())).append("/").append(rows.size()).append(" analysed papers.\n");
                if (benchmarkSelection != null) {
                    var search = searches.findByIdAndProjectIdAndStatus(benchmarkSelection.searchId(), projectId, SearchStatus.COMPLETED)
                            .orElseThrow(() -> new ResourceNotFoundException("No completed benchmark search was found."));
                    var benchmarkTable = new StringBuilder();
                    appendSelectedBenchmark(benchmarkTable, search, benchmarkSelection.benchmark());
                    table.append(benchmarkTable);
                    if (codeModeEnabled) {
                        var ranked = codeModePapers(literature.getById(userId, search.getId()), Set.of(), MAX_RANKED_COMPARE_PAPERS);
                        var rankedIds = ranked.stream().map(CodeModePaper::id).collect(Collectors.toSet());
                        var verified = codeModePapers(literature.getById(userId, search.getId(), LiteratureSearchService.View.VERIFIED),
                                rankedIds, MAX_VERIFIED_COMPARE_PAPERS);
                        if (ranked.size() + verified.size() >= 2) {
                            var baselineTable = search.getBenchmarkBaselines() == null ? "" : benchmarkTable.toString();
                            codeMode = new CodeModeInput(benchmarkSelection.benchmark(), ranked, verified, baselineTable);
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
                            .findFirst().orElseThrow(() -> new ResourceNotFoundException("The gap to validate was not found."));
                    snapshotReport = verification.completedSnapshotReport(verificationGapId, verificationSnapshotId).orElse(null);
                    target.evidenceLinks().forEach(link -> verificationEvidence.put(link.evidenceId(), link.explanation()));
                    if (!displayed.contains(target)) displayed.set(displayed.size() - 1, target);
                }
                var snapshotEvidence = snapshotReport == null ? Set.<UUID>of() : snapshotReport.papers().stream()
                        .map(ReportPaperDto::evidenceId).filter(Objects::nonNull).collect(Collectors.toUnmodifiableSet());
                var references = new ArrayList<GapReference>();
                table.append("| # | Gap | Type / origin | Status | Basis |\n| --- | --- | --- | --- | --- |\n");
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
                            table.append(" (source currently unavailable)");
                        }
                    }
                    table.append(" |\n");
                }
                gapReferences = List.copyOf(references);
                table.append("\nShowing ").append(Math.min(20, rows.size())).append("/").append(rows.size())
                        .append(" gaps. Proposed gaps and gaps that need review are suggestions, not confirmed conclusions.\n");
            }
            case "directions" -> {
                var rows = gaps.listDirections(userId, projectId);
                table.append("| Direction | Question / problem | Method | Novelty / feasibility / impact (out of 5) | Selection |\n| --- | --- | --- | --- | --- |\n");
                for (var direction : rows.stream().limit(20).toList()) {
                    var d = direction.details();
                    context.add(Map.of("direction", cell(direction.title()), "rationale", cell(direction.rationale()),
                            "details", cell(d == null ? null : json.writeValueAsString(d))));
                    String question = d == null || d.researchQuestion() == null || d.researchQuestion().isBlank() ? direction.problemStatement() : d.researchQuestion();
                    table.append("| ").append(cell(direction.title())).append(" | ").append(cell(question))
                            .append(" | ").append(cell(direction.proposedMethod())).append(" | ")
                            .append(d == null ? "Not rated" : score(d.novelty()) + " / " + score(d.feasibility()) + " / " + score(d.impact()))
                            .append(" | ").append(cell(direction.selectionStatus().name())).append(" |\n");
                }
                table.append("\nShowing ").append(Math.min(20, rows.size())).append("/").append(rows.size()).append(" directions. A missing score is not a score of 0.\n");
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
            table.append("\n### Saved sources and evidence\n");
            sources.values().stream().limit(50).forEach(citation -> {
                var e = citation.source();
                table.append("\n- **").append(citation.reference().label()).append("** — ").append(cell(e.paperTitle()));
                if (e.claim() != null) {
                    table.append(" — AI note: ").append(cell(e.claim()));
                    if (e.quote() != null) table.append(" — Verbatim quote from the abstract: ").append(cell(e.quote()));
                } else {
                    table.append(": ").append(cell(e.text())).append(" — ").append(cell(e.location()));
                }
                table.append(" — ").append(cell(Objects.toString(e.verificationStatus(), null)));
                String url = citation.reference().url();
                if (url != null) table.append(" — [Source](").append(url).append(")");
            });
            table.append("\n\nShowing ").append(Math.min(50, sources.size())).append("/").append(sources.size()).append(" evidence items.\n");
        }
        return new Snapshot(table.toString(), json.writeValueAsString(context), gapReferences, null, null);
    }

    private static String score(Integer value) { return value == null ? "Not rated" : value.toString(); }

    private static void appendSelectedBenchmark(StringBuilder table, LiteratureSearch search, String name) {
        var baselines = search.getBenchmarkBaselines();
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
        throw new ResourceNotFoundException("The benchmark was not found in the selected search.");
    }

    private static void appendBenchmarkBaselines(StringBuilder table, List<BenchmarkBaseline> baselines) {
        if (baselines == null || baselines.isEmpty()) return;
        table.append("\n\n### Baseline results by benchmark\n");
        for (var benchmark : baselines) {
            table.append("\n**").append(cell(benchmark.benchmark())).append("** · ").append(cell(benchmark.task()))
                    .append("\n\n");
            if (benchmark.results() == null || benchmark.results().isEmpty()) {
                table.append("No baseline result could be verified.\n");
                continue;
            }
            table.append("| Model | Metric | Split | Protocol | Score | Source and evidence |\n")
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
                if (item.page() != null) table.append(" · p. ").append(item.page());
                if (item.quote() != null && !item.quote().isBlank()) table.append(" · ").append(cell(item.quote()));
                if (item.protocolSourceUrls() != null) {
                    for (int i = 0; i < item.protocolSourceUrls().size(); i++) {
                        table.append(" · ").append(paperLink("Evaluation source " + (i + 1), item.protocolSourceUrls().get(i)));
                    }
                }
                table.append(" |\n");
            }
        }
    }

    private static void appendBenchmarkSota(StringBuilder table, List<BenchmarkSota> snapshots) {
        if (snapshots.isEmpty()) return;
        table.append("\n### Saved benchmark results\n");
        for (var benchmark : snapshots) {
            table.append("\n**").append(cell(benchmark.benchmark())).append("** · ").append(cell(benchmark.task()))
                    .append("\n\nBenchmark origin paper — ").append(paperLink(benchmark.originTitle(), benchmark.originUrl()));
            if (benchmark.windows() != null && !benchmark.windows().isEmpty()) {
                table.append("\n\nSearch windows — ").append(benchmark.windows().stream()
                        .map(window -> cell(window.start()) + " to " + cell(window.end()))
                        .collect(Collectors.joining(", ")));
            }
            if (benchmark.visualObservations() != null && !benchmark.visualObservations().isEmpty()) {
                table.append("\n\n**PDF observations to verify**\n");
                for (var item : benchmark.visualObservations()) {
                    table.append("\n- ").append(cell(item.model())).append(" · ").append(cell(item.metric())).append(" ")
                            .append(cell(item.score())).append("%".equals(item.unit()) ? "%" : "")
                            .append(" · ").append(paperLink(item.paperTitle(), item.sourceUrl()))
                            .append(" (p. ").append(item.page()).append(")");
                    if (item.protocol() != null && !item.protocol().isBlank()) {
                        table.append(" · ").append(cell(item.protocol()));
                    }
                }
            }
            if (!"found".equals(benchmark.status())) {
                table.append("\n\nNo leading result could be verified within the search range.\n");
                continue;
            }
            boolean leaderboardDates = benchmark.results().stream().anyMatch(item -> item.submissionMonth() != null);
            if (leaderboardDates) {
                table.append("\n\nRanked by leaderboard submission month, across the search windows above.");
            } else if ("leaderboard".equals(benchmark.rankingScope())) {
                table.append("\n\nRanked using figures from the official leaderboard.");
            } else if ("all_windows".equals(benchmark.rankingScope())) {
                table.append("\n\nRanked across the searched time windows.");
            } else {
                table.append("\n\nRanked within the most recent window that has verifiable results.");
            }
            table.append(" Each metric, split, protocol and unit is ranked separately.");
            if (benchmark.partial()) table.append(" The table includes only verified scores.");
            table.append("\n\n| Rank | Model | Split | Metric | Protocol | Score | Source and evidence |\n")
                    .append("| ---: | --- | --- | --- | --- | ---: | --- |\n");
            for (var item : benchmark.results()) {
                table.append("| ").append(item.rank() > 0 ? item.rank() : "—")
                        .append(" | ").append(cell(item.model())).append(" | ").append(cell(item.split()))
                        .append(" | ").append(cell(item.metric())).append(" | ").append(cell(item.protocol()))
                        .append(" | ").append(cell(item.score())).append("%".equals(item.unit()) ? "%" : "")
                        .append(" | ").append(paperLink(item.paperTitle(), item.sourceUrl())).append(" (");
                if (item.submissionMonth() != null) {
                    table.append("leaderboard submission ").append(cell(item.submissionMonth()));
                } else if (item.publicationDate() == null && "leaderboard".equals(benchmark.rankingScope())) {
                    table.append("leaderboard");
                } else {
                    table.append(cell(item.publicationDate()));
                }
                if (item.page() != null) table.append(", p. ").append(item.page());
                if (item.citesOrigin()) table.append(", cites the origin paper");
                table.append("). ").append(cell(item.quote()));
                if (item.protocolSourceUrls() != null && !item.protocolSourceUrls().isEmpty()) {
                    table.append(" (").append(java.util.stream.IntStream.range(0, item.protocolSourceUrls().size())
                            .mapToObj(i -> paperLink("Evaluation source " + (i + 1), item.protocolSourceUrls().get(i)))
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
            if (title == null || title.isBlank()) title = "Untitled source";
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
        if (value == null || value.isBlank()) return "Not reported";
        if (value.length() > 2000) value = value.substring(0, 2000) + "… [truncated]";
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
