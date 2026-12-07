# M4 evaluation

Run the suites from the AI service directory with its Python environment and configured model gateway.

- M4-001 through M4-010 test paper analysis, evidence grounding, chunk merging, and validation/test scores. M4-011 through M4-013 test cited Key findings for a single paper, incompatible splits, and a compatible setup. Run: `python -m evals.run_pipeline --suite m4-analysis --ai-url http://127.0.0.1:18000`.
- M4-010 checks that one paper's Cityscapes results keep the validation and test scores tied to their source columns. Results are written to `ai/evals/results/`.
- `m4-fulltext` runs live M4 analysis from ACL Anthology, PMLR, CVF, and NeurIPS and checks for `FULL_TEXT` and an original PDF page citation. M4-FT-001 uses the supplied abstract when arXiv fallback is disabled (`M4_ARXIV_FALLBACK=false`, the default). Run: `python -m evals.run_pipeline --suite m4-fulltext --ai-url http://127.0.0.1:18000`.
- M4-FT-007 tests fallback to a public abstract against a subscription-only publisher link; it does not look up alternate repository copies.
- The offline counterpart, `python -m pytest tests/unit/analysis/test_open_access.py`, freezes publisher responses to check retrieval failures, redirect handling, wrong-paper rejection, and JavaScript-only versus static PDF links. It also uses an image-only PDF to check fallback for remote scans and the explicit error for an unreadable upload.
