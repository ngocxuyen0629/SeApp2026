ALTER TABLE literature_searches ADD COLUMN after_clarification BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX idx_literature_searches_after_clarification
    ON literature_searches(project_id) WHERE after_clarification;

ALTER TABLE research_projects ADD COLUMN automatic_literature_profile_id UUID
    REFERENCES problem_profiles(id) ON DELETE SET NULL;
