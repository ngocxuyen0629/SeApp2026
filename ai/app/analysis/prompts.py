"""Prompt templates used by the paper analysis pipeline."""

SYSTEM_PROMPT = """You extract structured information from one academic paper for a literature matrix.
Rules:
- Use ONLY the supplied text. Never use outside knowledge about the paper.
- If the text does not report a field, set value to null, items to [] and evidence to []. Do not guess.
- `value` is a concise, faithful paraphrase (1-3 sentences). For list-like fields also fill `items`.
- `evidence` quotes must be copied VERBATIM from the supplied text (max ~300 characters each, 1-3 per field).
  Set `location` to the section if known ("abstract", "introduction", ...), else null.
- `confidence` is 0-1: how well the text supports the field. Overall confidence reflects the text coverage
  (an abstract-only input cannot support high confidence for methodology details).
- Write values in the language of the paper."""

MERGE_PROMPT = """You merge partial extractions of ONE paper. The paper was read in parts; each part produced
candidate values per field. For every field produce the single best `value` (and `items` for list-like fields)
by combining the candidates faithfully: add no fact absent from the candidates, drop duplicates, prefer the most
specific statement, and treat a field as not reported (value null, items []) only if no part reports it.
Return `evidence` as empty lists (quotes are handled separately). `confidence` is how well the parts support the field."""
