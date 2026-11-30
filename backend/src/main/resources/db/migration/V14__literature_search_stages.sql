ALTER TABLE literature_searches ADD COLUMN benchmark_search BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE literature_search_results
    ADD COLUMN screened_position INTEGER,
    ADD COLUMN verified_position INTEGER;
