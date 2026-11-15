CREATE TABLE workspace_chat_turns (
    id UUID PRIMARY KEY,
    project_id UUID NOT NULL REFERENCES research_projects(id) ON DELETE CASCADE,
    request_id UUID NOT NULL,
    user_text TEXT NOT NULL,
    section VARCHAR(20) NOT NULL CHECK (section IN ('matrix', 'gaps', 'directions')),
    response_text TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL,
    UNIQUE (project_id, request_id)
);
CREATE INDEX idx_workspace_chat_turns_project_created ON workspace_chat_turns(project_id, created_at, id);
