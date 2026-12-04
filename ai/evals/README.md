# M4 evaluation

Run the suites from the AI service directory with its Python environment and configured model gateway.

- M4-001 through M4-010 test paper analysis, evidence grounding, chunk merging, and validation/test scores. Run: `python -m evals.run_pipeline --suite m4-analysis --ai-url http://127.0.0.1:18000`.
- `python -m evals.run_m4_code_mode_app` runs the Code Mode gold cases through the FastAPI app with a disposable cache. Results are written to `ai/evals/results/`.
- M4CM-005 reads excerpts of the original Cityscapes tables and prose. It ranks the two author scores with Mapillary Vistas pretraining and keeps the no-extra-segmentation-data control separate. It checks exact row citations and the source wording for protocol membership.
- Workspace Compare uses the standard paper matrix. The standalone Code Mode evaluation can still run independently of the workspace.
