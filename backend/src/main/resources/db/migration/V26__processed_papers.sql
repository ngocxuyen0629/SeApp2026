CREATE TABLE processed_papers (
    paper_key TEXT NOT NULL,
    source_type TEXT NOT NULL CHECK (source_type IN ('html', 'pdf')),
    source_key TEXT NOT NULL,
    source_url TEXT NOT NULL,
    content JSONB NOT NULL,
    parsed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reusable BOOLEAN NOT NULL,
    PRIMARY KEY (source_type, source_key)
);

CREATE INDEX processed_papers_by_paper ON processed_papers (paper_key);
