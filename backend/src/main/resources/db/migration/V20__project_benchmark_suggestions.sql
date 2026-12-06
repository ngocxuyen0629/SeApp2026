CREATE TABLE project_benchmark_suggestions (
    project_id UUID PRIMARY KEY REFERENCES research_projects(id) ON DELETE CASCADE,
    profile_id UUID,
    profile_updated_at TIMESTAMP WITH TIME ZONE,
    discovery_id UUID,
    suggestions JSONB NOT NULL DEFAULT '[]'::jsonb,
    added_benchmarks JSONB NOT NULL DEFAULT '[]'::jsonb
);
