# M4 evaluation

Run the suites from the AI service directory with its Python environment and configured model gateway.

- M4-001 through M4-010 test paper analysis, evidence grounding, chunk merging, and validation/test scores. Run: `python -m evals.run_pipeline --suite m4-analysis --ai-url http://127.0.0.1:18000`.
- M4-010 checks that one paper's Cityscapes results keep the validation and test scores tied to their source columns. Results are written to `ai/evals/results/`.
