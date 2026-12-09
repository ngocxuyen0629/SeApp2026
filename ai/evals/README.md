# M4 evaluation

Run the suites from the AI service directory with its Python environment and configured model gateway.

- M4-001 through M4-010 test paper analysis, evidence grounding, chunk merging, and validation/test scores. M4-011 through M4-013 test cited Key findings for a single paper, incompatible splits, and a compatible setup. Run: `python -m evals.run_pipeline --suite m4-analysis --ai-url http://127.0.0.1:18000`.
- M4-010 checks that one paper's Cityscapes results keep the validation and test scores tied to their source columns. Results are written to `ai/evals/results/`.
- `m4-fulltext` checks publisher PDF page citations, supplied-abstract analysis with full-text retrieval disabled (M4-FT-001), and ar5iv section citations (M4-FT-008). When `OPENALEX_API_KEY` is configured, a cached OpenAlex PDF can supply the full text after direct PDF links fail. Run: `python -m evals.run_pipeline --suite m4-fulltext --ai-url http://127.0.0.1:18000`.
- Live paper-analysis steps in `m4-analysis` and `m4-fulltext` record deterministic checks as `rule_status` and a separate `evidence_judge` verdict. The judge checks each field against its own quoted evidence. A passing case requires both checks. This does not replace the comparison-specific judge in `m4-summary-quality`.
- M4-FT-007 tests fallback to a public abstract against a subscription-only publisher link; it does not look up alternate repository copies.
- The offline counterpart, `python -m pytest tests/unit/analysis/test_open_access.py`, freezes publisher responses to check retrieval failures, redirect handling, wrong-paper rejection, and JavaScript-only versus static PDF links. It also uses an image-only PDF to check fallback for remote scans and the explicit error for an unreadable upload.
- `m4-summary-quality` evaluates what the comparison summary says, regardless of its headings, length or format. It freezes the evidence inputs for eight live cases: a single paper, different splits, a compatible setup, inconsistent scores, abstract-only evidence, a real five-paper comparison, grouping across tasks and benchmarks, and ambiguous throughput evidence. Each step records the judge's reason and citations per criterion. Missing required findings or any critical factual/grounding error fails the case; optional findings and layout do not affect pass/fail. Keep the judge model and suite version fixed across prompt comparisons, and inspect flagged claims rather than treating a single judge as ground truth.
  - Before merging a summary prompt/model change, run `python -m evals.run_pipeline --suite m4-summary-quality --ai-url http://127.0.0.1:18962 --judge-model cx/gpt-6.1-sol --repeat 3` against the isolated QA stack. Use a judge distinct from the generator (`M4_KEY_FINDINGS_LLM_MODEL`, default `cx/gpt-6.2-sol`). The suite includes five replay controls: valid table, wrong split, unsupported ranking, missing interpretation, and benchmark context borrowed from an unrelated excerpt. They go directly to the judge and pass only when it returns the expected kind of verdict. Use `--mode replay` to calibrate the judge separately. Require all repeats to pass; inspect `missing_required`, `critical_errors` and any unexpected control verdicts in the JSON report.
  - Spot-check a saved comparison in the backend-backed demo project as well. Open citations for claims involving scores, rankings, or explanations of method differences. Confirm the paper, model variant, metric, split and material conditions, and verify that the cited text supports the interpretation. Record the claim and citation labels when something fails. The frozen tests isolate synthesis; the demo check also covers the evidence actually selected and rendered.

## M4/M6 judge and live Validate

The M4 and M6 judges default to `cx/gpt-6.2-sol`; use `--judge-model` to override. Run the calibration independently:

```sh
python -m evals.run_pipeline --suite evidence-judge-controls --mode replay
python -m evals.run_pipeline --suite m6-validate --ai-url http://127.0.0.1:18000
```

The live M6 suite calls the real Validate AI endpoint with configured OpenAlex/gateway access. It tests SegFormer's HTML evidence, exact ACL BERT identity, decisive abstract evidence in both directions, and abstention when the abstract does not establish the required evaluation language. The pipeline checks verdict and returned source metadata; the judge checks whether the cited excerpts support the verdict and core reasoning. It sees no expected answer, code grade, or HTML/PDF arm label. `UNCLEAR` does not count as a pass. A semantic judge does not independently check that a returned quote exists in the publisher's document. Review its reasons for factual problems, including unsupported ancillary details.

## M6 Validate: paired abstract vs. PDF

From `ai/`, run:

```sh
python -m evals.run_m6_validate --output evals/results/m6-validate.json
```

The [six cases](data/m6/validate-pdf.yaml) use four fixed papers with public abstracts and publisher PDFs. Cases include methods details only in the PDF, evidence that's already in the abstract, the zero-shot versus eight-exemplar distinction, and a deliberately wrong PDF that must not be cited. `--case M6-PDF-001` runs just one case. The paired arms use `M6_LLM_MODEL` from the configured LLM gateway; there is no Clef or OpenAlex search dependency.

Both arms share the **same live classification and abstract assessment**. The abstract-only arm stops there; the other runs the real optional PDF fallback on those same results. The report includes PDFs attempted, added time, verdicts, whether a follow-up search would be requested, source quotes, and the scope check. A decisive verdict needs the expected result and supporting quote; PDF-derived evidence must match a manually checked page and reference terms. `NEEDS_REVIEW` is correct only for the wrong-document control; elsewhere it is unresolved. The report separates unresolved cases from wrong verdicts and unsupported citations.

Each arm also gets its own `evidence_judge` verdict and reason. For example, the judge can accept an appropriately cautious abstract-only abstention that the code still scores as `unresolved`. Use `--no-judge` to run the original code checks alone. Clef modes do not call this judge.

This measures the effect of PDF fallback on fixed first-round evidence. Actual second searches, project persistence, direction generation and app end-to-end latency are outside this eval.

### M6 inline citations

```sh
python -m evals.run_m6_citations --output evals/results/m6-citations.json
```

The [citation cases](data/m6/citations.yaml) send fixed excerpts to the live M6 synthesis model. Both the targeted checks and the inline-citation judge (`--judge-model`, default `cx/gpt-6.2-sol`) must pass. The cases check that internal source labels stay out of prose and that M6 cites an answer to a discovery question while leaving an unresolved question open. The judge gets the gap, generated reasoning and limitations, citation links, and supplied evidence, without expected answers. The `evidence-judge-controls` replay suite calibrates it with correct citations, swapped sources despite correct claims, and a missing citation for a directly evidenced limitation. This suite does not search for papers or write project data.

### Experimental Clef triage across several papers

```sh
python -m evals.run_m6_validate --clef-triage --output evals/results/m6-clef-triage.json
```

Add `--clef-model clef` to compare standard Clef with the default Clef Flash. This mode uses five multi-paper cases from the same M6 suite: two public abstracts and authored controls, including a three-paper holdout. Clef gets the gap, its explicit scope conditions, and the decisive detail to look for, but no expected labels. It chooses statuses and sentence IDs for the conditions, decisive detail, and stance. Code derives four paper actions (`READ_PDF`, `SUPPORT`, `REFUTE`, `SKIP`), handles conflicts, and ranks up to ten PDF candidates by how many scope conditions they match. The report checks wrong decisive actions as well as overall accuracy. No PDFs are downloaded in this mode; the trial does not change the app's PDF limit or turn on Clef in Validate.

To test those decisions on real search results, start with `--clef-live --prepare-only --snapshot evals/results/m6-openalex.json --output evals/results/m6-openalex-capture.json`. The configured LLM extracts conditions and writes up to three queries, then M6's first-round selector fetches a shortlist from OpenAlex. Review the raw abstracts against the **gap text**, without seeing model decisions. An audit JSON maps case IDs to `{"next": "READ_PDF", "papers": {"W123": "READ_PDF", "W456": "SKIP", "W789": null}}`. Use `null` to leave an ambiguous abstract ungraded, or omit `next` if the overall action cannot be scored. Papers without abstracts are retained in the snapshot but excluded from abstract triage.

Run with `--clef-live --snapshot evals/results/m6-openalex.json --audit evals/results/m6-openalex-review.json --output evals/results/m6-openalex-clef.json`. Both Clef variants receive the exact same automatically generated conditions and shortlist by default; add `--clef-model clef-flash` to run Flash only. The audit stays local and measures missed PDF candidates, extra PDF candidates, and wrong decisive routes. This checks first-round decisions only; it does not fetch PDFs or execute the proposed next search.

Add `--named-paper-first` to compare identity-first triage on that same shortlist, using a different report path. The model must copy the paper reference from the gap. A unique DOI or title match (or a unique short name before a subtitle) is required before scoring the paper's abstract. A missing or ambiguous match requests another search; it does not hand a similar paper to Clef. General gaps continue through the regular trial. `--case M6-ID-001 --case M6-ID-002 --case M6-ID-003` selects three held-out named-paper cases for fresh capture. Use the same snapshot for both arms. None of these options changes Validate.

Add `--verify-named` with `--named-paper-first` to test the full named-paper path through a verdict. As in M6 search, records with the same normalized full title count as one source; prefer a record with an abstract, then a non-arXiv record. Different full titles that share a short name remain ambiguous. Exact DOI matching happens before grouping. Duplicate records in older snapshots stay visible in the audit without occupying additional PDF slots. The ordinary verification code reads the selected source when Clef requests PDF evidence and checks the quoted page and scope before a verdict; otherwise it checks the abstract. The report records snapshot search rounds separately from PDF attempts, counting a verification shared by both models once. A suggested second search is reported rather than executed.

When Clef is unavailable, add `--replay-triage path/to/recorded.json`. The JSON maps case ID to `{gap, papers}`, where `papers` maps OpenAlex ID to `{abstract, decisions}` and `decisions` maps model name to its original report paper row. Replay requires the same gap, paper ID, and abstract and checks that any decisive quote is present. Reports flag replay explicitly; identity lookup and verdict verification still run.
