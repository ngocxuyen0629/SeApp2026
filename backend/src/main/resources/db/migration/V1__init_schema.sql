-- SEApp initial schema (see docs/data-model.md)

CREATE TABLE users (
    id            UUID PRIMARY KEY,
    email         VARCHAR(255) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    display_name  VARCHAR(255) NOT NULL,
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE research_project (
    id            UUID PRIMARY KEY,
    user_id       UUID         NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    title         VARCHAR(500) NOT NULL,
    original_idea TEXT         NOT NULL,
    domain        VARCHAR(255),
    current_stage VARCHAR(40)  NOT NULL DEFAULT 'DEFINE_IDEA',
    status        VARCHAR(40)  NOT NULL DEFAULT 'ACTIVE',
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX idx_project_user ON research_project (user_id);

CREATE TABLE problem_profile (
    id                   UUID PRIMARY KEY,
    project_id           UUID        NOT NULL REFERENCES research_project (id) ON DELETE CASCADE,
    version              INT         NOT NULL,
    profile_data         JSONB       NOT NULL,
    clarification_status VARCHAR(40) NOT NULL DEFAULT 'IN_PROGRESS',
    stale_downstream     BOOLEAN     NOT NULL DEFAULT FALSE,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, version)
);

CREATE TABLE paper (
    id                UUID PRIMARY KEY,
    title             TEXT        NOT NULL,
    authors           JSONB,
    publication_year  INT,
    doi               VARCHAR(255) UNIQUE,
    external_id       VARCHAR(255),
    source            VARCHAR(40),
    abstract_text     TEXT,
    source_url        TEXT,
    publication_venue VARCHAR(500),
    open_access_url   TEXT,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_paper_external ON paper (source, external_id);

CREATE TABLE project_paper (
    id               UUID PRIMARY KEY,
    project_id       UUID        NOT NULL REFERENCES research_project (id) ON DELETE CASCADE,
    paper_id         UUID        NOT NULL REFERENCES paper (id),
    relevance_status VARCHAR(40) NOT NULL DEFAULT 'CANDIDATE',
    relevance_score  DOUBLE PRECISION,
    relevance_reason TEXT,
    reading_status   VARCHAR(40) NOT NULL DEFAULT 'UNREAD',
    tags             JSONB,
    user_note        TEXT,          -- personal notes, kept separate from extracted content
    found_by_query   TEXT,
    added_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (project_id, paper_id)
);

CREATE TABLE paper_analysis (
    id                UUID PRIMARY KEY,
    paper_id          UUID        NOT NULL REFERENCES paper (id),
    project_id        UUID        NOT NULL REFERENCES research_project (id) ON DELETE CASCADE,
    fields            JSONB       NOT NULL,   -- research_problem, methodology, ... each {value, source: EXTRACTED|USER_EDITED}
    content_scope     VARCHAR(40) NOT NULL,   -- METADATA_ONLY | ABSTRACT | FULL_TEXT
    extraction_status VARCHAR(40) NOT NULL,
    review_status     VARCHAR(40) NOT NULL DEFAULT 'UNREVIEWED',
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE evidence (
    id                  UUID PRIMARY KEY,
    paper_id            UUID        NOT NULL REFERENCES paper (id),
    paper_analysis_id   UUID REFERENCES paper_analysis (id) ON DELETE CASCADE,
    evidence_text       TEXT        NOT NULL,
    source_location     VARCHAR(255),         -- null when unknown; never fabricated
    evidence_type       VARCHAR(40) NOT NULL, -- LIMITATION, FINDING, METHOD, FUTURE_WORK, ...
    verification_status VARCHAR(40) NOT NULL DEFAULT 'UNVERIFIED',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE research_gap (
    id                     UUID PRIMARY KEY,
    project_id             UUID         NOT NULL REFERENCES research_project (id) ON DELETE CASCADE,
    title                  VARCHAR(500) NOT NULL,
    description            TEXT         NOT NULL,
    gap_type               VARCHAR(40)  NOT NULL,
    origin                 VARCHAR(40)  NOT NULL DEFAULT 'POTENTIAL', -- EXPLICIT_LIMITATION | POTENTIAL
    verification_status    VARCHAR(40)  NOT NULL DEFAULT 'CANDIDATE',
    reasoning_summary      TEXT,
    proposed_questions     JSONB,
    known_limitations      JSONB,
    novelty_assessment     JSONB,
    feasibility_assessment JSONB,
    impact_assessment      JSONB,
    search_scope           JSONB,       -- queries / sources / paper count used to verify
    stale                  BOOLEAN      NOT NULL DEFAULT FALSE,
    created_at             TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE gap_evidence (
    id                UUID PRIMARY KEY,
    gap_id            UUID        NOT NULL REFERENCES research_gap (id) ON DELETE CASCADE,
    evidence_id       UUID        NOT NULL REFERENCES evidence (id) ON DELETE CASCADE,
    relationship_type VARCHAR(40) NOT NULL, -- SUPPORTING | CONTRADICTING | CONTEXTUAL
    explanation       TEXT
);

CREATE TABLE research_direction (
    id                    UUID PRIMARY KEY,
    project_id            UUID         NOT NULL REFERENCES research_project (id) ON DELETE CASCADE,
    gap_id                UUID         NOT NULL REFERENCES research_gap (id) ON DELETE CASCADE,
    title                 VARCHAR(500) NOT NULL,
    problem_statement     TEXT,
    research_question     TEXT,
    rationale             TEXT,
    proposed_method       TEXT,
    required_resources    TEXT,
    expected_contribution TEXT,
    feasibility_summary   TEXT,
    remaining_uncertainty TEXT,
    novelty_score         DOUBLE PRECISION,
    feasibility_score     DOUBLE PRECISION,
    impact_score          DOUBLE PRECISION,
    total_score           DOUBLE PRECISION,
    score_formula         VARCHAR(255),
    selection_status      VARCHAR(40)  NOT NULL DEFAULT 'PROPOSED',
    created_at            TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE agent_run (
    id              UUID PRIMARY KEY,
    project_id      UUID        NOT NULL REFERENCES research_project (id) ON DELETE CASCADE,
    workflow_type   VARCHAR(60) NOT NULL,
    current_step    VARCHAR(80),
    status          VARCHAR(40) NOT NULL,
    iteration_count INT         NOT NULL DEFAULT 0,
    stop_reason     VARCHAR(255),
    started_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    completed_at    TIMESTAMPTZ,
    error_summary   TEXT
);

CREATE TABLE agent_step_log (
    id               UUID PRIMARY KEY,
    agent_run_id     UUID        NOT NULL REFERENCES agent_run (id) ON DELETE CASCADE,
    step_name        VARCHAR(80) NOT NULL,
    input_reference  VARCHAR(255),
    output_reference VARCHAR(255),
    status           VARCHAR(40) NOT NULL,
    execution_ms     BIGINT,
    error_message    TEXT,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
