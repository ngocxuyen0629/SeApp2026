UPDATE literature_searches
SET status = 'FAILED',
    completed_at = CURRENT_TIMESTAMP,
    error_message = 'Tìm paper theo benchmark đã chuyển sang OpenAlex.'
WHERE provider = 'semanticscholar'
  AND search_purpose = 'EVIDENCE_SEARCH'
  AND benchmark_search
  AND status IN ('PENDING', 'RUNNING');
