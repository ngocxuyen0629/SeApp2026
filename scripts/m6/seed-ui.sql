\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'seapp_m6' OR current_user <> 'seapp_m6' THEN
    RAISE EXCEPTION 'UI seed refuses non-isolated database';
  END IF;
END $$;
-- Supply the UUID of the project created through the UI as ui_project_id.
SELECT p.id AS checked_project_id FROM research_projects p JOIN users u ON u.id=p.user_id
WHERE p.id=:'ui_project_id'::uuid AND u.email='demo@seapp.dev' AND p.original_idea LIKE 'M6 UI test%'
\gset
UPDATE research_projects SET current_stage='GAP_VERIFICATION' WHERE id=:'checked_project_id'::uuid;
UPDATE research_journey_stages SET status='COMPLETED', completed_at=now(),
  completion_note='M6 UI fixture boundary: earlier modules were not executed'
WHERE project_id=:'checked_project_id'::uuid
  AND stage IN ('IDEA_CLARIFICATION','LITERATURE_DISCOVERY','PAPER_ANALYSIS','GAP_DISCOVERY');
UPDATE research_journey_stages SET status='IN_PROGRESS'
WHERE project_id=:'checked_project_id'::uuid AND stage='GAP_VERIFICATION';
INSERT INTO research_gaps(id,project_id,title,description,gap_type)
VALUES('67000000-0000-0000-0000-000000000006',:'checked_project_id'::uuid,
  'Cross-domain validation of LLM-assisted systematic review screening',
  'Investigate independent validation across research domains. This is a candidate gap, not an established finding; no seed paper evidence is asserted.',
  'METHODOLOGICAL') ON CONFLICT (id) DO NOTHING;
COMMIT;
