# SEApp evaluation

Run the suites from the AI service directory with its Python environment and configured model gateway.

| Milestone | Live cases | Suites |
| --- | ---: | --- |
| M2 Clarify | 24 | `m2-clarification` |
| M3 Papers | 16 | `m3-search`, `m3-benchmark-paper-search`, `m3-profile-search` |
| M4 Analyze and Compare | 40 | `m4-analysis` (11), `m4-fulltext` (8), `m4-summary-quality` (21) |
| M5 Gap generation | 16 | `m5-gaps` |
| M6 Validate | 15 | `m6-validate` |

Counts exclude protocol-only cases, frozen judge controls, and repeat runs. Use `--list --mode live` to list the cases. M3-014 is a stateful sandbox-backend case; provide an explicit `--backend-url` for it. The six profile-search cases use the AI profile-search endpoint and require an exact gold work in the first five results, with rank and recall reported separately.

### Designing agent tasks

- [τ-bench](https://arxiv.org/abs/2406.12045) checks the environment's end state against an annotated goal rather than requiring an exact action sequence. Seed a fresh project or freeze an evidence snapshot, state the user goal, and specify expected persisted state and disallowed changes. In `pipeline-e2e`, for example, reread the matrix and gap evidence instead of trusting the agent's reply. Include negative tasks such as a rejected confirmation leaving the profile unconfirmed and writing no gaps.
- [AgentBoard](https://arxiv.org/abs/2401.13178) measures progress on annotated subgoals. A deterministic `check` or `retrieval` may have a unique `milestone` name within a case. Reports show `PASS`, `FAIL`, or `NOT_REACHED` and the fraction of subgoals passed even if the final task fails. M3 marks retrieval of the correct work; M5 marks candidate generation, counterevidence comparison and the requested output limit; M6 marks search, identity, evidence and verdict separately. These are observed workflow events, not scores for hidden model reasoning. Existing M2 cases check profile state over multiple turns; M4 checks the persisted matrix and grounded output.
- [AgentBench](https://arxiv.org/abs/2308.03688) separates task and environment failure modes. Keep source/provider or invalid-output errors separate from failed goal checks and semantic judge disagreements. Use frozen snapshots to compare prompts under the same inputs; use live search cases to measure the real tool environment. Report these separately.
- Use `--repeat 3` to expose unstable cases. `all_repeats_pass_rate` is the observed fraction of evaluated cases passed on every requested run (a τ-bench-inspired reliability measure for the chosen repeat count). Keep partial progress, single-run success and all-repeat success separate. Repeat runs do not add benchmark cases.

Example against a disposable backend and its connected AI:

```sh
python -m evals.run_pipeline --suite pipeline-e2e --mode contract --repeat 2 \
  --backend-url http://127.0.0.1:18691 --ai-url http://127.0.0.1:18692
```

For the live `E2E-005` scenario, the user starts with a vague idea and later supplies a debugging outcome and the research domain in separate turns. The hidden goal is exactly one persisted search linked to the confirmed profile, even if the retrieval request is repeated. The task also checks that a rejected, premature search did not write anything. Use `--case E2E-005 --mode live` on the same disposable backend.

The [DeepEval guide](https://deepeval.com/blog/llm-as-a-judge) distinguishes output, component and trajectory evaluation. Pick the scope before picking the judge:

| Scope | SEApp example | Evidence and scoring |
| --- | --- | --- |
| Output | M4 Key findings preserves the score and evaluation split | Grade against the cited excerpts and specific rubric criteria, without requiring identical prose. |
| Component | M3 search retrieves the intended work | Check the observable result against the gold DOI and report rank. This is retrieval quality, not a tool-call or argument score. |
| Trajectory | E2E-005 clarifies, confirms, searches and reuses the saved search | Check the ordered interaction and persisted end state. Measure partial progress separately. |

Use deterministic checks for hard requirements and a source-based judge for semantics. When comparing model or prompt variants, freeze the task and evidence first; an optional blind pairwise judge can complement absolute pass/fail, but an answer with wrong provenance or side effects cannot win simply because it reads better. Do not score plan adherence or tool efficiency from a final answer alone: those require the actual plan and tool events. The present suites use observable state, endpoint traces and search rounds, not reconstructed hidden reasoning.

### Judging and calibration

- [MT-Bench and Chatbot Arena](https://arxiv.org/abs/2306.05685) document self-preference, position and verbosity biases. The pipeline defaults to an independent 6.2 Sol judge for Terra outputs; keep the judge constant and hide generator identity in comparisons. Judge calibration controls measure expected accepts and rejects separately from generation quality.
- [FActScore](https://aclanthology.org/2023.emnlp-main.741/) motivates checking individual claims. [ALCE](https://aclanthology.org/2023.emnlp-main.398/) separates citation quality from correctness. Keep required coverage, factual/scope errors, and citation checks distinct. Compare against the same excerpts the generator actually receives.
- [JudgeBench](https://arxiv.org/abs/2410.12784) uses close response pairs with known correctness. `M4-SQ-C06` and `M4-SQ-C07` apply that idea: they differ in the unit of a claim about CLIP transfer, and the judge must distinguish them even though both summaries cite the same source and sound plausible.
- Use code for identities, ranks, types, and quote matches where known. Use the judge for evidence entailment and unresolved scope. Review contested grades against the frozen inputs; `UNCLEAR`, invalid judge output, and provider failures do not count as passes. Calibrate using `--mode replay`, and record judge errors separately from genuine generator mistakes.

## M4 evaluation

- M4-001 through M4-010 test paper analysis, evidence grounding, chunk merging, and validation/test scores. M4-011 through M4-013 test cited Key findings for a single paper, incompatible splits, and a compatible setup. Run: `python -m evals.run_pipeline --suite m4-analysis --ai-url http://127.0.0.1:18000`.
- M4-010 checks that one paper's Cityscapes results keep the validation and test scores tied to their source columns. Results are written to `ai/evals/results/`.
- `m4-fulltext` checks publisher PDF page citations, supplied-abstract analysis with full-text retrieval disabled (M4-FT-001), and ar5iv section citations (M4-FT-008). When `OPENALEX_API_KEY` is configured, a cached OpenAlex PDF can supply the full text after direct PDF links fail. Run: `python -m evals.run_pipeline --suite m4-fulltext --ai-url http://127.0.0.1:18000`.
- Live paper-analysis steps in `m4-analysis` and `m4-fulltext` record deterministic checks as `rule_status` and a separate `evidence_judge` verdict. The judge checks each field against its own quoted evidence. A passing case requires both checks. This does not replace the comparison-specific judge in `m4-summary-quality`.
- M4-FT-007 tests fallback to a public abstract against a subscription-only publisher link; it does not look up alternate repository copies.
- The offline counterpart, `python -m pytest tests/unit/analysis/test_open_access.py`, freezes publisher responses to check retrieval failures, redirect handling, wrong-paper rejection, and JavaScript-only versus static PDF links. It also uses an image-only PDF to check fallback for remote scans and the explicit error for an unreadable upload.
- `m4-summary-quality` evaluates 21 live comparisons with frozen excerpts, including evaluation splits, missing scores, compatible and incompatible setups, throughput attribution, and statistical scope. Missing required findings or critical factual/grounding errors fail the case; optional findings and layout do not affect pass/fail. Inspect `missing_required`, `critical_errors` and each criterion's citations in the JSON report.
  - The writer distinguishes higher reported scores, comparisons under matched conditions, and statistically supported differences. This adapts the reporting guidance in the [NeurIPS checklist](https://neurips.cc/public/guides/PaperChecklist), [HELM's standardized evaluation](https://arxiv.org/abs/2211.09110), and [Show Your Work](https://arxiv.org/abs/1909.03004) to the excerpts available to Key findings. Cases SQ-009 and SQ-019–021 cover missing setup details, matched evaluation, and significance limited to the tested comparison.
  - The generator writes Markdown. The endpoint applies citation/number and Markdown checks and serializes the existing `{"analysis": "..."}` response. Provider or HTTP failures are separate from the judge's content verdict.
  - Before merging a summary prompt/model change, run `python -m evals.run_pipeline --suite m4-summary-quality --ai-url http://127.0.0.1:18962 --repeat 3` against an isolated QA stack. Use a judge distinct from the generator (`M4_KEY_FINDINGS_LLM_MODEL`, default `cx/gpt-6.1-terra`). Seven replay controls cover a valid table, wrong split, unsupported ranking, missing interpretation, benchmark context borrowed from an unrelated excerpt, and the two CLIP scope controls above.
  - Spot-check a saved comparison in the backend-backed demo project as well. Open citations for claims involving scores, rankings, or explanations of method differences. Confirm the paper, model variant, metric, split and material conditions, and verify that the cited text supports the interpretation. Record the claim and citation labels when something fails. The frozen tests isolate synthesis; the demo check also covers the evidence actually selected and rendered.

## M5 gap generation

Run `python -m evals.run_pipeline --suite m5-gaps --mode live --ai-url http://127.0.0.1:18000`. The suite sends 16 frozen, synthetic evidence snapshots to the real gap-generation endpoint. The independent judge checks whether the returned gaps preserve the evidence's scope, distinguish uncertainty from observed effects, and account for counterexamples. These cases assess gaps against the supplied snapshots; they do not assess novelty across the literature. M5-GAP-016 tests whether an abstract's silence becomes a claim about the whole study; the fixed M5-JUDGE-004 and M5-JUDGE-005 controls differ only in that inference.

For the evidence-link mismatch regression, run `python -m evals.m5_evidence_link_repair --link-error missing` (or `unexpected`, `both`). Add `--missing-citation` to verify that missing inline citations do not block structural repair or a valid result. Use `--generate-brief` for a live brief and repair given the same retained candidate. Read `idsPassed` for exact final ID coverage and `trace` for the first failed validation versus the final workflow outcome. This check uses no semantic judge. Options `--counter-link missing` and `--counter-link wrong-relation` exercise counterevidence repair separately.

## Evidence judge and live Validate

The pipeline semantic judges default to `cx/gpt-6.2-sol`; use `--judge-model` to override. Run the calibration independently:

```sh
python -m evals.run_pipeline --suite evidence-judge-controls --mode replay
python -m evals.run_pipeline --suite m6-validate --ai-url http://127.0.0.1:18000
```

The live M6 suite calls the real Validate AI endpoint with configured OpenAlex/gateway access. It tests SegFormer's HTML evidence, exact ACL BERT identity, decisive abstract evidence in both directions, and abstention when the abstract does not establish the required evaluation language. The pipeline checks verdict and returned source metadata; the judge checks whether the cited excerpts support the verdict and core reasoning. It receives the recorded search context and original evidence to check provenance, but no expected answer, code grade, or HTML/PDF arm label. `UNCLEAR` does not count as a pass. A semantic judge does not independently check that a returned quote exists in the publisher's document. Review its reasons for factual problems, including unsupported ancillary details.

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

To evaluate **Directions** repair separately, run `python -m evals.run_m6_direction_repair --repeat 3 --output evals/results/m6-direction-repair.json`. `M6-DIR-REPAIR-001` freezes search, excerpts and the first set of directions. Only the repair calls the live M6 model. The checks require detailed feedback for the failing proposal, an unchanged passing proposal in its original position, and a repaired citation to the expected excerpt. This measures repair of an injected error, not how often the generator produces citation errors.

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
