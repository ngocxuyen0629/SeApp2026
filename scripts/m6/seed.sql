\set ON_ERROR_STOP on
BEGIN;
DO $$ BEGIN
  IF current_database() <> 'seapp_m6' OR current_user <> 'seapp_m6' THEN
    RAISE EXCEPTION 'M6 seed refuses non-isolated database';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM users WHERE email = 'm6-owner@test.invalid') THEN
    RAISE EXCEPTION 'Create fixture users through auth before seeding';
  END IF;
END $$;
INSERT INTO research_projects(id,user_id,title,original_idea,current_stage)
SELECT '66000000-0000-0000-0000-000000000001',id,'M6 ISOLATED FIXTURE','Evaluate automated literature screening','GAP_VERIFICATION'
FROM users WHERE email='m6-owner@test.invalid'
ON CONFLICT (id) DO NOTHING;
INSERT INTO research_gaps(id,project_id,title,description,gap_type)
VALUES('66000000-0000-0000-0000-000000000002','66000000-0000-0000-0000-000000000001',
'External validation of automated literature screening','Evaluate whether independent validation across domains is still limited.','METHODOLOGICAL')
ON CONFLICT (id) DO NOTHING;
INSERT INTO evidence(id,project_id,evidence_text,origin_type,source_location)
VALUES('66000000-0000-0000-0000-000000000003','66000000-0000-0000-0000-000000000001',
'SYNTHETIC M5 boundary fixture; not a real paper','AI_INFERENCE','{"fixture":"m6-isolated-m5-boundary"}')
ON CONFLICT (id) DO NOTHING;
INSERT INTO gap_evidence(id,gap_id,evidence_id,relationship_type)
VALUES('66000000-0000-0000-0000-000000000004','66000000-0000-0000-0000-000000000002',
'66000000-0000-0000-0000-000000000003','CONTEXTUAL') ON CONFLICT (id) DO NOTHING;
INSERT INTO research_directions(id,project_id,gap_id,title)
VALUES('66000000-0000-0000-0000-000000000005','66000000-0000-0000-0000-000000000001',
'66000000-0000-0000-0000-000000000002','SYNTHETIC M5 direction: must survive M6') ON CONFLICT (id) DO NOTHING;
INSERT INTO research_gaps(id,project_id,title,description,gap_type)
VALUES('66000000-0000-0000-0000-000000000006','66000000-0000-0000-0000-000000000001',
'Cross-domain validation of LLM-assisted systematic review screening',
'Investigate independent validation across research domains. This is a candidate gap, not an established finding; no seed paper evidence is asserted.',
'METHODOLOGICAL') ON CONFLICT (id) DO NOTHING;
COMMIT;
