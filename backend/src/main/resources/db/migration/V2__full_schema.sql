-- ==========================================
-- V2: Full schema aligned with DBML spec
-- Drops old tables and recreates everything
-- ==========================================

-- Drop old tables (in safe dependency order)
DROP TABLE IF EXISTS agent_step_log     CASCADE;
DROP TABLE IF EXISTS agent_run          CASCADE;
DROP TABLE IF EXISTS direction_evidence CASCADE;
DROP TABLE IF EXISTS gap_evidence       CASCADE;
DROP TABLE IF EXISTS research_direction CASCADE;
DROP TABLE IF EXISTS research_gap       CASCADE;
DROP TABLE IF EXISTS evidence           CASCADE;
DROP TABLE IF EXISTS document_chunks    CASCADE;
DROP TABLE IF EXISTS project_documents  CASCADE;
DROP TABLE IF EXISTS paper_analysis     CASCADE;
DROP TABLE IF EXISTS project_paper      CASCADE;
DROP TABLE IF EXISTS paper              CASCADE;
DROP TABLE IF EXISTS literature_search_results CASCADE;
DROP TABLE IF EXISTS literature_searches       CASCADE;
DROP TABLE IF EXISTS problem_profile    CASCADE;
DROP TABLE IF EXISTS research_journey_stages   CASCADE;
DROP TABLE IF EXISTS research_project   CASCADE;
DROP TABLE IF EXISTS users              CASCADE;

-- ==========================================
-- ENUMS
-- ==========================================

DO $$ BEGIN
    CREATE TYPE user_role AS ENUM ('USER','ADMIN');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE project_status AS ENUM ('ACTIVE','ARCHIVED','COMPLETED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE clarification_status AS ENUM ('DRAFT','IN_PROGRESS','CLARIFIED','NEEDS_REVIEW');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE journey_stage AS ENUM (
        'IDEA_CLARIFICATION','LITERATURE_DISCOVERY','PAPER_ANALYSIS',
        'GAP_DISCOVERY','GAP_VERIFICATION','DIRECTION_SELECTION'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE journey_status AS ENUM ('NOT_STARTED','IN_PROGRESS','NEEDS_REVIEW','COMPLETED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE search_purpose AS ENUM (
        'INITIAL_DISCOVERY','GAP_VERIFICATION','EVIDENCE_SEARCH','SUPPLEMENTARY_SEARCH'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE search_status AS ENUM ('PENDING','RUNNING','COMPLETED','FAILED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE relevance_status AS ENUM ('UNREVIEWED','SELECTED','REJECTED','NEEDS_REVIEW');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE reading_status AS ENUM ('UNREAD','READING','READ','NEEDS_REVISIT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE extraction_status AS ENUM ('PENDING','PROCESSING','COMPLETED','FAILED','LOW_QUALITY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE review_status AS ENUM ('PENDING','REVIEWED','NEEDS_REVISION','REJECTED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE analysis_scope AS ENUM ('METADATA','ABSTRACT','FULL_TEXT','UPLOADED_PDF');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE document_source AS ENUM (
        'USER_UPLOAD','OPEN_ACCESS_URL','EXTERNAL_PROVIDER','OTHER'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE document_processing_status AS ENUM (
        'PENDING','PROCESSING','COMPLETED','FAILED','LOW_QUALITY'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE extraction_method AS ENUM ('PDF_TEXT','OCR','HTML','API','MANUAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE evidence_type AS ENUM (
        'AUTHOR_LIMITATION','RESEARCH_FINDING','METHODOLOGY','DATASET','FUTURE_WORK',
        'SUPPORTING_EVIDENCE','CONTRADICTING_EVIDENCE','CONTEXTUAL_EVIDENCE','OTHER'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE evidence_origin AS ENUM ('PAPER','AI_INFERENCE','USER');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE evidence_verification_status AS ENUM (
        'UNVERIFIED','VERIFIED','REJECTED','NEEDS_REVIEW'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE gap_type AS ENUM (
        'THEORETICAL','METHODOLOGICAL','DATASET','CONTEXT','POPULATION',
        'EVALUATION','REPRODUCIBILITY','APPLICATION','OTHER'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE gap_origin AS ENUM ('EXPLICIT_LIMITATION','POTENTIAL_GAP','USER_PROPOSED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE gap_verification_status AS ENUM (
        'PROPOSED','UNDER_VERIFICATION','EVIDENCE_SUPPORTED',
        'UNSUPPORTED','CONTRADICTED','NEEDS_REVIEW'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE question_status AS ENUM ('PROPOSED','SELECTED','REJECTED','EDITED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE direction_status AS ENUM ('PROPOSED','SELECTED','REJECTED','ALTERNATIVE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE relation_type AS ENUM ('SUPPORTING','CONTRADICTING','CONTEXTUAL');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE note_entity_type AS ENUM (
        'PAPER','GAP','QUESTION','DIRECTION','PROFILE','GENERAL'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE agent_run_status AS ENUM (
        'PENDING','RUNNING','COMPLETED','FAILED','CANCELLED','WAITING_FOR_USER'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE agent_step_status AS ENUM (
        'PENDING','RUNNING','COMPLETED','FAILED','SKIPPED'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE tag_type AS ENUM ('TOPIC','METHOD','RELEVANCE','CUSTOM');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE graph_node_type AS ENUM (
        'RESEARCH_TOPIC','RESEARCH_PROBLEM','PAPER','METHOD','DATASET',
        'RESEARCH_GAP','RESEARCH_QUESTION','RESEARCH_DIRECTION'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE graph_origin_type AS ENUM ('METADATA','AI_INFERENCE','USER');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE graph_relationship_type AS ENUM (
        'INVESTIGATES_PROBLEM','USES_METHOD','EVALUATES_DATASET','SUPPORTS_GAP',
        'CONTRADICTS_FINDING','SUGGESTS_QUESTION','LEADS_TO_DIRECTION',
        'CITES_PAPER','RELATED_TO'
    );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ==========================================
-- 1. USER & RESEARCH WORKSPACE
-- ==========================================

CREATE TABLE users (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email          VARCHAR(255) NOT NULL UNIQUE,
    password_hash  VARCHAR(255) NOT NULL,
    display_name   VARCHAR(150),
    role           user_role    NOT NULL DEFAULT 'USER',
    is_active      BOOLEAN      NOT NULL DEFAULT TRUE,
    email_verified BOOLEAN      NOT NULL DEFAULT FALSE,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ
);

CREATE TABLE research_projects (
    id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id        UUID           NOT NULL REFERENCES users (id),
    title          VARCHAR(255)   NOT NULL,
    original_idea  TEXT           NOT NULL,
    domain         VARCHAR(255),
    current_stage  journey_stage,
    status         project_status NOT NULL DEFAULT 'ACTIVE',
    created_at     TIMESTAMPTZ    NOT NULL DEFAULT now(),
    updated_at     TIMESTAMPTZ
);
CREATE INDEX idx_research_projects_user_id ON research_projects (user_id);

CREATE TABLE problem_profiles (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id           UUID                 NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    version              INT                  NOT NULL,
    profile_data         JSONB                NOT NULL,
    clarification_status clarification_status NOT NULL DEFAULT 'DRAFT',
    created_by           VARCHAR(20)          NOT NULL DEFAULT 'USER',
    created_at           TIMESTAMPTZ          NOT NULL DEFAULT now(),
    updated_at           TIMESTAMPTZ,
    UNIQUE (project_id, version)
);

CREATE TABLE research_journey_stages (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id      UUID           NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    stage           journey_stage  NOT NULL,
    status          journey_status NOT NULL DEFAULT 'NOT_STARTED',
    completion_note TEXT,
    started_at      TIMESTAMPTZ,
    completed_at    TIMESTAMPTZ,
    updated_at      TIMESTAMPTZ,
    UNIQUE (project_id, stage)
);

-- ==========================================
-- 2. LITERATURE DISCOVERY & ANALYSIS
-- ==========================================

CREATE TABLE papers (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    title             TEXT         NOT NULL,
    doi               VARCHAR(255) UNIQUE,
    abstract          TEXT,
    publication_year  INT,
    publication_venue VARCHAR(500),
    source_url        TEXT,
    source_provider   VARCHAR(100),
    external_id       VARCHAR(255),
    authors           JSONB,
    metadata          JSONB,
    created_at        TIMESTAMPTZ  NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ,
    UNIQUE (source_provider, external_id)
);
CREATE INDEX idx_papers_publication_year ON papers (publication_year);

CREATE TABLE literature_searches (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id         UUID           NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    problem_profile_id UUID           REFERENCES problem_profiles (id),
    provider           VARCHAR(100),
    query_text         TEXT           NOT NULL,
    search_purpose     search_purpose NOT NULL DEFAULT 'INITIAL_DISCOVERY',
    status             search_status  NOT NULL DEFAULT 'PENDING',
    result_count       INT            NOT NULL DEFAULT 0,
    error_message      TEXT,
    started_at         TIMESTAMPTZ,
    completed_at       TIMESTAMPTZ,
    created_at         TIMESTAMPTZ    NOT NULL DEFAULT now()
);

CREATE TABLE literature_search_results (
    search_id       UUID        NOT NULL REFERENCES literature_searches (id) ON DELETE CASCADE,
    paper_id        UUID        NOT NULL REFERENCES papers (id),
    relevance_score DECIMAL(6,5),
    rank_position   INT,
    raw_result      JSONB,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (search_id, paper_id)
);

CREATE TABLE project_papers (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id       UUID             NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    paper_id         UUID             NOT NULL REFERENCES papers (id),
    relevance_status relevance_status NOT NULL DEFAULT 'UNREVIEWED',
    reading_status   reading_status   NOT NULL DEFAULT 'UNREAD',
    relevance_score  DECIMAL(6,5),
    user_note        TEXT,
    added_at         TIMESTAMPTZ      NOT NULL DEFAULT now(),
    reviewed_at      TIMESTAMPTZ,
    UNIQUE (project_id, paper_id)
);

CREATE TABLE paper_analyses (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id         UUID              NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    paper_id           UUID              NOT NULL REFERENCES papers (id),
    version            INT               NOT NULL DEFAULT 1,
    research_problem   TEXT,
    research_objective TEXT,
    target_context     TEXT,
    methodology        TEXT,
    dataset_or_sample  TEXT,
    evaluation_metrics JSONB,
    main_findings      TEXT,
    limitations        TEXT,
    future_work        TEXT,
    matrix_data        JSONB,
    extraction_status  extraction_status NOT NULL DEFAULT 'PENDING',
    review_status      review_status     NOT NULL DEFAULT 'PENDING',
    analysis_scope     analysis_scope    NOT NULL DEFAULT 'ABSTRACT',
    confidence_score   DECIMAL(5,4),
    created_by         VARCHAR(20)       NOT NULL DEFAULT 'AI',
    created_at         TIMESTAMPTZ       NOT NULL DEFAULT now(),
    UNIQUE (project_id, paper_id, version)
);

-- ==========================================
-- 3. PDF & EVIDENCE
-- ==========================================

CREATE TABLE project_documents (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id         UUID                       NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    paper_id           UUID                       REFERENCES papers (id),
    uploaded_by        UUID                       REFERENCES users (id),
    original_filename  VARCHAR(500)               NOT NULL,
    storage_key        TEXT                       NOT NULL,
    mime_type          VARCHAR(100),
    file_size_bytes    BIGINT,
    document_source    document_source            NOT NULL DEFAULT 'USER_UPLOAD',
    processing_status  document_processing_status NOT NULL DEFAULT 'PENDING',
    extraction_method  extraction_method,
    extraction_quality DECIMAL(5,4),
    error_message      TEXT,
    uploaded_at        TIMESTAMPTZ                NOT NULL DEFAULT now(),
    processed_at       TIMESTAMPTZ
);

CREATE TABLE document_chunks (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id        UUID        NOT NULL REFERENCES project_documents (id) ON DELETE CASCADE,
    chunk_index        INT         NOT NULL,
    page_number        INT,
    section_name       VARCHAR(255),
    start_offset       INT,
    end_offset         INT,
    chunk_text         TEXT        NOT NULL,
    extraction_quality DECIMAL(5,4),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (document_id, chunk_index)
);
CREATE INDEX idx_document_chunks_page ON document_chunks (page_number);

CREATE TABLE evidence (
    id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id          UUID                         NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    paper_id            UUID                         REFERENCES papers (id),
    paper_analysis_id   UUID                         REFERENCES paper_analyses (id),
    document_id         UUID                         REFERENCES project_documents (id),
    chunk_id            UUID                         REFERENCES document_chunks (id),
    evidence_text       TEXT                         NOT NULL,
    source_location     JSONB,
    evidence_type       evidence_type                NOT NULL DEFAULT 'OTHER',
    origin_type         evidence_origin              NOT NULL DEFAULT 'PAPER',
    verification_status evidence_verification_status NOT NULL DEFAULT 'UNVERIFIED',
    confidence_score    DECIMAL(5,4),
    created_at          TIMESTAMPTZ                  NOT NULL DEFAULT now()
);

-- ==========================================
-- 4. RESEARCH GAP & DIRECTION
-- ==========================================

CREATE TABLE research_gaps (
    id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id             UUID                    NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    title                  VARCHAR(500)            NOT NULL,
    description            TEXT                    NOT NULL,
    gap_type               gap_type                NOT NULL DEFAULT 'OTHER',
    claim_origin           gap_origin              NOT NULL DEFAULT 'POTENTIAL_GAP',
    verification_status    gap_verification_status NOT NULL DEFAULT 'PROPOSED',
    reasoning_summary      TEXT,
    novelty_assessment     JSONB,
    feasibility_assessment JSONB,
    impact_assessment      JSONB,
    known_limitations      TEXT,
    reviewed_at            TIMESTAMPTZ,
    created_at             TIMESTAMPTZ             NOT NULL DEFAULT now(),
    updated_at             TIMESTAMPTZ
);

CREATE TABLE gap_evidence (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    gap_id            UUID          NOT NULL REFERENCES research_gaps (id) ON DELETE CASCADE,
    evidence_id       UUID          NOT NULL REFERENCES evidence (id) ON DELETE CASCADE,
    relationship_type relation_type NOT NULL,
    explanation       TEXT,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    UNIQUE (gap_id, evidence_id, relationship_type)
);

CREATE TABLE research_questions (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id    UUID            NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    gap_id        UUID            REFERENCES research_gaps (id),
    question_text TEXT            NOT NULL,
    rationale     TEXT,
    status        question_status NOT NULL DEFAULT 'PROPOSED',
    created_by    VARCHAR(20)     NOT NULL DEFAULT 'AI',
    created_at    TIMESTAMPTZ     NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ
);

CREATE TABLE research_directions (
    id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id               UUID             NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    gap_id                   UUID             REFERENCES research_gaps (id),
    research_question_id     UUID             REFERENCES research_questions (id),
    title                    VARCHAR(500)     NOT NULL,
    problem_statement        TEXT,
    rationale                TEXT,
    proposed_method          TEXT,
    required_data_resources  JSONB,
    expected_contribution    TEXT,
    feasibility_summary      TEXT,
    remaining_uncertainties  TEXT,
    counter_evidence_summary TEXT,
    novelty_score            DECIMAL(5,2),
    feasibility_score        DECIMAL(5,2),
    impact_score             DECIMAL(5,2),
    total_score              DECIMAL(5,2),
    score_method             JSONB,
    selection_status         direction_status NOT NULL DEFAULT 'PROPOSED',
    selected_at              TIMESTAMPTZ,
    created_at               TIMESTAMPTZ      NOT NULL DEFAULT now(),
    updated_at               TIMESTAMPTZ
);

CREATE TABLE direction_evidence (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    direction_id      UUID          NOT NULL REFERENCES research_directions (id) ON DELETE CASCADE,
    evidence_id       UUID          NOT NULL REFERENCES evidence (id) ON DELETE CASCADE,
    relationship_type relation_type NOT NULL,
    explanation       TEXT,
    created_at        TIMESTAMPTZ   NOT NULL DEFAULT now(),
    UNIQUE (direction_id, evidence_id, relationship_type)
);

-- ==========================================
-- 5. WORKFLOW & NOTES
-- ==========================================

CREATE TABLE research_notes (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id         UUID             NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    title              VARCHAR(255),
    content            TEXT             NOT NULL,
    linked_entity_type note_entity_type NOT NULL DEFAULT 'GENERAL',
    linked_entity_id   UUID,
    created_at         TIMESTAMPTZ      NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ
);

CREATE TABLE agent_runs (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id       UUID             NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    workflow_type    VARCHAR(100)     NOT NULL,
    current_step     VARCHAR(100),
    status           agent_run_status NOT NULL DEFAULT 'PENDING',
    iteration_count  INT              NOT NULL DEFAULT 0,
    max_iterations   INT              NOT NULL DEFAULT 5,
    input_reference  JSONB,
    output_reference JSONB,
    stop_reason      TEXT,
    error_summary    TEXT,
    started_at       TIMESTAMPTZ,
    completed_at     TIMESTAMPTZ,
    created_at       TIMESTAMPTZ      NOT NULL DEFAULT now()
);

CREATE TABLE agent_step_logs (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agent_run_id      UUID              NOT NULL REFERENCES agent_runs (id) ON DELETE CASCADE,
    step_name         VARCHAR(100)      NOT NULL,
    step_order        INT               NOT NULL,
    input_reference   JSONB,
    output_reference  JSONB,
    status            agent_step_status NOT NULL DEFAULT 'PENDING',
    execution_time_ms BIGINT,
    error_message     TEXT,
    started_at        TIMESTAMPTZ,
    completed_at      TIMESTAMPTZ,
    created_at        TIMESTAMPTZ       NOT NULL DEFAULT now(),
    UNIQUE (agent_run_id, step_order)
);

-- ==========================================
-- 6. ORGANIZATION & RESEARCH MAP
-- ==========================================

CREATE TABLE research_tags (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID         NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    name       VARCHAR(100) NOT NULL,
    tag_type   tag_type     NOT NULL DEFAULT 'CUSTOM',
    created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (project_id, name)
);

CREATE TABLE project_paper_tags (
    project_paper_id UUID NOT NULL REFERENCES project_papers (id) ON DELETE CASCADE,
    tag_id           UUID NOT NULL REFERENCES research_tags (id) ON DELETE CASCADE,
    PRIMARY KEY (project_paper_id, tag_id)
);

CREATE TABLE paper_collections (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id  UUID         NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    name        VARCHAR(255) NOT NULL,
    description TEXT,
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE collection_papers (
    collection_id    UUID        NOT NULL REFERENCES paper_collections (id) ON DELETE CASCADE,
    project_paper_id UUID        NOT NULL REFERENCES project_papers (id) ON DELETE CASCADE,
    added_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (collection_id, project_paper_id)
);

CREATE TABLE research_graph_nodes (
    id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id         UUID              NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    node_type          graph_node_type   NOT NULL,
    label              VARCHAR(500)      NOT NULL,
    description        TEXT,
    linked_entity_type VARCHAR(50),
    linked_entity_id   UUID,
    origin_type        graph_origin_type NOT NULL DEFAULT 'AI_INFERENCE',
    created_at         TIMESTAMPTZ       NOT NULL DEFAULT now()
);

CREATE TABLE research_graph_edges (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id        UUID                    NOT NULL REFERENCES research_projects (id) ON DELETE CASCADE,
    source_node_id    UUID                    NOT NULL REFERENCES research_graph_nodes (id) ON DELETE CASCADE,
    target_node_id    UUID                    NOT NULL REFERENCES research_graph_nodes (id) ON DELETE CASCADE,
    relationship_type graph_relationship_type NOT NULL,
    evidence_id       UUID                    REFERENCES evidence (id),
    origin_type       graph_origin_type       NOT NULL DEFAULT 'AI_INFERENCE',
    explanation       TEXT,
    created_at        TIMESTAMPTZ             NOT NULL DEFAULT now(),
    UNIQUE (source_node_id, target_node_id, relationship_type)
);
