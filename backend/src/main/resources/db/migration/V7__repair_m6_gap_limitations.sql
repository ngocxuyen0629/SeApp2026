-- Repair only the legacy newline representation written by a completed M6 run.
-- Exact comparison with its latest snapshot leaves later edits and M5-only rows intact.
WITH latest AS (
    SELECT DISTINCT ON (gap_id) gap_id, report_json::jsonb -> 'knownLimitations' AS limitations
    FROM gap_verification_snapshots
    WHERE status = 'COMPLETED' AND report_json IS NOT NULL
    ORDER BY gap_id, started_at DESC, id DESC
)
UPDATE research_gaps g
SET known_limitations = latest.limitations::text
FROM latest
WHERE g.id = latest.gap_id
  AND jsonb_typeof(latest.limitations) = 'array'
  AND g.known_limitations = array_to_string(
      ARRAY(SELECT jsonb_array_elements_text(latest.limitations)), E'\n');
