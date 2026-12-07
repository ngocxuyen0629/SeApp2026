CREATE TABLE project_matrix_findings (
    project_id UUID PRIMARY KEY REFERENCES research_projects (id) ON DELETE CASCADE,
    snapshot JSONB NOT NULL
);
