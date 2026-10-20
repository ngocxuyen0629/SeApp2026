-- ==========================================
-- V3: normalized citation count on papers
-- ==========================================
-- Citation count was previously derived ad-hoc from provider-specific keys
-- in the raw `metadata` JSONB (OpenAlex: `cited_by_count`,
-- Semantic Scholar: `citationCount`). Store one normalized column instead.

ALTER TABLE papers ADD COLUMN citation_count INT;

-- Backfill existing rows from the raw metadata snapshot.
UPDATE papers
SET citation_count = CASE
    WHEN metadata ->> 'cited_by_count' ~ '^[0-9]+$' THEN (metadata ->> 'cited_by_count')::int
    WHEN metadata ->> 'citationCount'  ~ '^[0-9]+$' THEN (metadata ->> 'citationCount')::int
    ELSE NULL
END;
