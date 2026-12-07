# M4 evaluation

Run the suites from the AI service directory with its Python environment and configured model gateway.

- M4-001 through M4-010 test paper analysis, evidence grounding, chunk merging, and validation/test scores. M4-011 through M4-013 test cited Key findings for a single paper, incompatible splits, and a compatible setup. Run: `python -m evals.run_pipeline --suite m4-analysis --ai-url http://127.0.0.1:18000`.
- M4-010 checks that one paper's Cityscapes results keep the validation and test scores tied to their source columns. Results are written to `ai/evals/results/`.
- `m4-fulltext` runs live M4 analysis from ACL Anthology, PMLR, CVF, and NeurIPS and checks for `FULL_TEXT` and an original PDF page citation. M4-FT-001 uses the supplied abstract when arXiv fallback is disabled (`M4_ARXIV_FALLBACK=false`, the default). Run: `python -m evals.run_pipeline --suite m4-fulltext --ai-url http://127.0.0.1:18000`.
- M4-FT-007 tests fallback to a public abstract against a subscription-only publisher link; it does not look up alternate repository copies.
- The offline counterpart, `python -m pytest tests/unit/analysis/test_open_access.py`, freezes publisher responses to check retrieval failures, redirect handling, wrong-paper rejection, and JavaScript-only versus static PDF links. It also uses an image-only PDF to check fallback for remote scans and the explicit error for an unreadable upload.
- `m4-summary-quality` evaluates what the comparison summary says, regardless of its headings, length or format. It freezes the evidence inputs for eight live cases: a single paper, different splits, a compatible setup, inconsistent scores, abstract-only evidence, a real five-paper comparison, grouping across tasks and benchmarks, and ambiguous throughput evidence. Each step records the judge's reason and citations per criterion. Missing required findings or any critical factual/grounding error fails the case; optional findings and layout do not affect pass/fail. Keep the judge model and suite version fixed across prompt comparisons, and inspect flagged claims rather than treating a single judge as ground truth.
  - Before merging a summary prompt/model change, run `python -m evals.run_pipeline --suite m4-summary-quality --ai-url http://127.0.0.1:18962 --judge-model cx/gpt-6.2-sol --repeat 3` against the isolated QA stack. The suite includes five replay controls: valid table, wrong split, unsupported ranking, missing interpretation, and benchmark context borrowed from an unrelated excerpt. They go directly to the judge and pass only when it returns the expected kind of verdict. Use `--mode replay` to calibrate the judge separately. Require all repeats to pass; inspect `missing_required`, `critical_errors` and any unexpected control verdicts in the JSON report.
  - Spot-check a saved comparison in the backend-backed demo project as well. Open citations for claims involving scores, rankings, or explanations of method differences. Confirm the paper, model variant, metric, split and material conditions, and verify that the cited text supports the interpretation. Record the claim and citation labels when something fails. The frozen tests isolate synthesis; the demo check also covers the evidence actually selected and rendered.

## M6 Validate: search coverage and paper budget

From `ai/`, run:

```sh
python -m evals.run_m6_search --snapshot evals/results/m6-openalex.snapshot.json --output evals/results/m6-search.report.json
```

A new snapshot path fetches live OpenAlex rankings using the configured AI environment; an existing path replays those rankings offline. Use the same snapshot when comparing configurations. The [eight cases](data/m6/validation-search.yaml) contain known papers to look for, with public sources and reasons. Only the fixed queries are sent to OpenAlex.

The report compares the previous query-order policy (3 queries, 8 papers) with round-robin selection at 1–3 queries **per round** and total paper caps of 4, 6, 8, 10, 12 and 16. It reports first-round and forced-follow-up coverage separately: cases with a reference hit, cases with a reference hit that has an abstract, total references found, recall, reciprocal rank and actual papers selected. The `candidate_pool` shows which references were available in any of the fetched results, so misses can be distinguished from references lost by selection. A reference match indicates retrieval, not that the abstract is sufficient to decide the gap. This suite does not measure automatic query planning, the decision to run a second round, or the model's verification verdict.

## M6 Validate: second-round routing

```sh
python -m evals.run_m6_routing --output evals/results/m6-routing.json
python -m evals.run_m6_routing --model clef --output evals/results/m6-routing-clef.json
```

Requires the configured LLM gateway and Cloudflare Workers AI credentials. The [routing cases](data/m6/follow-up-routing.yaml) replay identical first-round evidence through the current live M6 synthesis and routing, a quote-and-stance rule, and live Clef Flash (default) or Clef. Expected actions and follow-up references stay out of the model inputs. Cases include direct counterexamples, searchable missing conditions (including an empty first search), and details that require a specific full text or private source. Most first-round excerpts are controlled fixtures; three follow-up reference papers also appeared in the separate OpenAlex retrieval eval.

Check missed `SEARCH_AGAIN` decisions, unnecessary searches, unsupported `STOP_ENOUGH` decisions, provider errors, and decision latency. This replay measures routing only. It makes no search requests, does not produce an end-to-end verdict, and does not change Validate.

### Live search after the routing decision

```sh
python -m evals.run_m6_live_followup --output evals/results/m6-live-followup.json
```

Uses public OpenAlex results and the configured LLM and Clef Flash. On five live first-round cases and one separately marked seeded zero-shot case, the two routers receive the same classified papers. The eval always runs one shared second round as a counterfactual, but credits a router with its outcome only if it chose `SEARCH_AGAIN`. The LLM writes the second set of queries from the gap, first-round queries and excerpts, with exact repeats removed; production's current planner does not receive that history. Both paths use two queries per round and a shared 12-paper cap. Reports include generated queries, excerpts and reference hits, before/after verdicts, projected policy verdicts, and elapsed time including planning, OpenAlex, classification and synthesis. Review actual quotes before counting new evidence as decisive; a reference hit or changed model verdict alone is insufficient. This runs outside the app and excludes persistence and direction writing.

For a disputed routing decision, keep the gap and classifier stance fixed, change only the material condition in the excerpt (for example, zero versus eight worked examples), and compare the routing answer to a separate question about the condition. This distinguishes an error reading the excerpt from an error applying it to the stop/search decision.

The engine's provisional verdict must pass a separate condition-by-condition check. Every condition must have a matching verbatim fragment from the same eligible source. An unresolved condition can trigger a targeted second search; otherwise the verdict remains `NEEDS_REVIEW`. The live report includes the scope check beside the verdict when it ran. Compare against a saved report from before the change to measure the effect on the current engine.

When a promising abstract leaves a specific condition unclear, Validate can check one matching open-access PDF in the same verification run. The scope check still requires verbatim evidence, now from a numbered PDF page. An explicit scope mismatch skips the PDF; an inaccessible PDF or inconclusive check retains the abstract-based verdict and follow-up decision.
