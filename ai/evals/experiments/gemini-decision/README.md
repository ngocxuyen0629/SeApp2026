# Gemini Decision 1 experiment for M2

This prototype routes simple decisions through Gemini and retains Terra for profile extraction and generated responses. The files here are for an isolated evaluation checkout. The normal AI service does not import them.

From the root of an isolated checkout at the same base, apply the patch and copy the adapter into the AI package.

```powershell
git apply --check ai/evals/experiments/gemini-decision/workflow.patch
git apply ai/evals/experiments/gemini-decision/workflow.patch
Copy-Item ai/evals/experiments/gemini-decision/decision_experiment.py ai/app/clarification/decision_experiment.py
```

Run an isolated live AI service with a separate clarification data directory and a loopback port. Set `LLM_MODEL=cx/gpt-6.1-terra` and provide `GEMINI_API_KEY` through the service environment. Point `ai/evals/run_m2.py --base-url` at that service. Use the supplied synthetic dataset.

The prototype needs further evaluation of routing accuracy, dialogue quality, and a comparison with rules alone before integration into the normal AI service.
