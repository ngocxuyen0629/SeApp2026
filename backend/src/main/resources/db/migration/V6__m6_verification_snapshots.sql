CREATE TABLE gap_verification_snapshots (
    id UUID PRIMARY KEY REFERENCES agent_runs(id) ON DELETE CASCADE,
    gap_id UUID NOT NULL REFERENCES research_gaps(id) ON DELETE CASCADE,
    status VARCHAR(255) NOT NULL CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
    started_at TIMESTAMPTZ NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    report_json JSONB
);
CREATE INDEX gap_verification_snapshot_latest ON gap_verification_snapshots(gap_id, status, started_at DESC);
CREATE UNIQUE INDEX gap_verification_one_active ON gap_verification_snapshots(gap_id) WHERE status = 'RUNNING';
