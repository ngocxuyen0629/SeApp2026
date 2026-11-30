-- Run with psql in the disposable Compose eval database after Flyway migrations.
BEGIN;
DO $guard$
BEGIN
    IF current_database() <> 'seapp_eval' OR current_user <> 'seapp_eval' THEN
        RAISE EXCEPTION 'This fixture requires the Compose eval database and role';
    END IF;
END;
$guard$;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
INSERT INTO users (id, email, password_hash, display_name, email_verified)
VALUES ('fc500000-0000-4000-8000-000000000001', 'compare-selection-fixture@example.test',
        crypt('EvalOnlyAa1!Compare', gen_salt('bf')), 'Compare eval fixture', true)
ON CONFLICT (id) DO NOTHING;

INSERT INTO research_projects (id, user_id, title, original_idea, current_stage)
VALUES ('fc500000-0000-4000-8000-000000000002', 'fc500000-0000-4000-8000-000000000001',
        'Benchmark selection eval', 'Compare published benchmark results.', 'LITERATURE_DISCOVERY')
ON CONFLICT (id) DO NOTHING;

INSERT INTO literature_searches (id, project_id, query_text, status, benchmark_search, created_at, benchmark_sota)
VALUES
    ('fc500000-0000-4000-8000-000000000003', 'fc500000-0000-4000-8000-000000000002',
     'Older Cityscapes search', 'COMPLETED', true, '2026-11-01T00:00:00Z',
     '[
       {"benchmark":"Cityscapes","task":"Semantic segmentation","origin_title":"The Cityscapes Dataset for Semantic Urban Scene Understanding","status":"found","partial":false,
        "results":[{"paper_title":"Dense Prediction With Attentive Feature Aggregation","model":"AFA-DLA","metric":"mIoU","split":"test","protocol":"Published comparison","score":"83.58","unit":"%","direction":"higher","quote":"Cityscapes test mIoU 83.58.","rank":1}]},
       {"benchmark":"BDD100K","task":"Semantic segmentation","origin_title":"BDD100K","status":"not_found","partial":false,"results":[]}
     ]'::jsonb),
    ('fc500000-0000-4000-8000-000000000004', 'fc500000-0000-4000-8000-000000000002',
     'Newer GSM8K search', 'COMPLETED', true, '2026-11-02T00:00:00Z',
     '[
       {"benchmark":"GSM8K","task":"Math reasoning","origin_title":"Training Verifiers to Solve Math Word Problems","status":"found","partial":false,
        "results":[{"paper_title":"Synthetic GSM8K finder","model":"Fixture-GSM","metric":"accuracy","split":"test","protocol":"Fixture protocol","score":"91.25","unit":"%","direction":"higher","quote":"Synthetic GSM8K score 91.25.","rank":1}]}
     ]'::jsonb)
ON CONFLICT (id) DO NOTHING;
COMMIT;
