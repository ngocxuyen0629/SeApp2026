from app.analysis.key_findings import NO_FINDINGS, valid_key_findings


def test_key_findings_require_known_citations_on_every_bullet():
    labels = {"E1", "E2"}
    assert valid_key_findings("- Both studies used the dataset [E1] [E2].", labels)
    assert valid_key_findings(NO_FINDINGS, labels)
    assert not valid_key_findings("- The papers disagree [E3].", labels)
    assert not valid_key_findings("- Both studied the same dataset [E1].\n- One was better.", labels)
    assert not valid_key_findings("- A link [here](https://example.org) [E1].", labels)
