CREATE TABLE project_paper_pdfs (
    id            UUID PRIMARY KEY,
    project_id    UUID NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    sha256        VARCHAR(64) NOT NULL,
    benchmark_key VARCHAR(255) NOT NULL,
    pdf           BYTEA NOT NULL,
    full_text     TEXT,
    read_status   VARCHAR(32) NOT NULL,
    evidence      TEXT NOT NULL,
    review_reasons TEXT NOT NULL,
    title         TEXT NOT NULL,
    doi           VARCHAR(255),
    arxiv_id      VARCHAR(255),
    paper_id      UUID REFERENCES papers (id),
    confirmed_at  TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL,
    CONSTRAINT uq_project_paper_pdf UNIQUE (project_id, sha256, benchmark_key)
);

CREATE INDEX idx_project_paper_pdf_benchmark ON project_paper_pdfs (project_id, benchmark_key, created_at DESC);
CREATE INDEX idx_project_paper_pdf_confirmed ON project_paper_pdfs (project_id, paper_id, confirmed_at DESC)
    WHERE confirmed_at IS NOT NULL;
CREATE INDEX idx_project_paper_pdf_expiration ON project_paper_pdfs (created_at) WHERE confirmed_at IS NULL;
