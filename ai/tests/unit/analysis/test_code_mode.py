import asyncio
import json

import httpx
import pytest
import yaml
from fastapi.testclient import TestClient
from langchain_core.messages import AIMessage

from app.analysis import code_mode, comparison
from app.analysis.code_mode import execute_program
from app.core.config import settings
from app.core.fulltext_cache import CachedDocument
from evals import m4_code_mode_sandbox as sandbox
from evals.run_pipeline import HERE, run_case


def document(name, score, *, scope="Benchmark: SpeechBench; Protocol: official evaluation"):
    return CachedDocument(f"https://example.test/{name}", "fixture", 0, "", [{
        "caption": "Table 1. SpeechBench word error rates",
        "page": 3,
        "scope": scope,
        "rows": [["Method", "WER (test %)"], ["Other", "0.1"], [f"{name} (Ours)", score]],
    }])


def test_code_mode_combines_two_papers_and_ranks_lower_wer_first():
    source = """
a = read("a", 1, "WER (test %)", "SpeechBench", "official evaluation")
b = read("b", 1, "WER (test %)", "SpeechBench", "official evaluation")
result = rank(merge(a, b))
"""
    rows = execute_program(source, {"a": document("Atlas", "8.2"), "b": document("Beacon", "7.1")})
    assert [(row.paper, row.score, row.rank) for row in rows] == [("b", 7.1, 1), ("a", 8.2, 2)]
    assert rows[0].quote == "Beacon (Ours) | 7.1"


def test_code_mode_reads_documented_protocol_in_an_original_table_caption():
    paper = document("Atlas", "8.2", scope="")
    paper.tables[0]["caption"] = "Table 1. SpeechBench results using the official evaluation protocol."
    program = 'result = rank(read("a", 1, "WER (test %)", "SpeechBench", "using the official evaluation protocol"))'
    rows = execute_program(program, {"a": paper})
    assert [(row.model, row.score) for row in rows] == [("Atlas", 8.2)]


def test_sandbox_limits_code_mode_until_commentary_finishes(monkeypatch):
    async def run():
        docs = {"a": document("Atlas", "8.2"), "b": document("Beacon", "7.1")}
        body = {"question": "Compare test WER.", "papers": [
            {"id": paper, "title": paper, "source_url": doc.source_url, "tables": doc.tables}
            for paper, doc in docs.items()
        ]}
        full = asyncio.Event()
        overflow = asyncio.Event()
        release = asyncio.Event()
        calls = 0

        async def ignore_store(*args, **kwargs):
            return None

        async def lookup(_doi, source_url):
            return next(doc for doc in docs.values() if doc.source_url == source_url)

        async def compare_tables(_question, documents):
            program = 'result = rank(read("a", 1, "WER (test %)", "SpeechBench", "official evaluation"))'
            return execute_program(program, documents), program

        async def write_commentary(_question, _payload):
            nonlocal calls
            calls += 1
            if calls == 10:
                full.set()
            if calls == 11:
                overflow.set()
            await release.wait()
            return {"analysis": "Done"}

        async def baseline(_request):
            return []

        monkeypatch.setattr(sandbox, "store_document", ignore_store)
        monkeypatch.setattr(sandbox, "lookup_document", lookup)
        monkeypatch.setattr(sandbox, "compare_tables", compare_tables)
        monkeypatch.setattr(sandbox, "_write_commentary", write_commentary)
        monkeypatch.setattr(sandbox, "_baseline", baseline)
        async with sandbox.app.router.lifespan_context(sandbox.app):
            transport = httpx.ASGITransport(app=sandbox.app)
            async with httpx.AsyncClient(transport=transport, base_url="http://fixture") as client:
                requests = [asyncio.create_task(client.post("/compare/code-mode?include_report=true", json=body))
                            for _ in range(11)]
                try:
                    await asyncio.wait_for(full.wait(), timeout=2)
                    with pytest.raises(TimeoutError):
                        await asyncio.wait_for(overflow.wait(), timeout=0.1)
                    response = await asyncio.wait_for(client.post("/compare/baseline", json=body), timeout=2)
                    assert response.status_code == 200
                finally:
                    release.set()
                    results = await asyncio.gather(*requests)
                assert calls == 11
                assert all(result.status_code == 200 for result in results)

    asyncio.run(run())


@pytest.mark.parametrize("source", [
    'import os\nresult = rank()',
    'result = open("file")',
    'result = read.__class__',
    'result = read("unknown", 1, "WER (test %)", "SpeechBench", "official evaluation")',
    'result = rank(read("a", 1, "WER (test %)", "SpeechBench", "invented protocol"))',
    'result = rank(read("a", 1, "WER (validation %)", "SpeechBench", "official evaluation"))',
    'result = read("a", 1, "WER (test %)", "SpeechBench", "official evaluation")',
])
def test_code_mode_rejects_unavailable_operations_and_unverified_cells(source):
    with pytest.raises(ValueError):
        execute_program(source, {"a": document("Atlas", "8.2")})


@pytest.mark.parametrize(("case_id", "program"), [
    ("M4CM-001-CODE", """
val = read("afa", 1, "mIoU (val %)", "Cityscapes", "without using extra segmentation datasets")
test = read("afa", 1, "mIoU (test %)", "Cityscapes", "without using extra segmentation datasets")
other = read("decouple", 1, "mIoU (test %)", "Cityscapes", "Mapillary pretraining")
result = rank(merge(val, test, other))
"""),
    ("M4CM-002-CODE", """
a = read("atlas", 1, "WER (test %)", "SpeechBench", "official evaluation")
b = read("beacon", 1, "WER (test %)", "SpeechBench", "official evaluation")
result = rank(merge(a, b))
"""),
    ("M4CM-003-CODE", """
s = read("segformer", 1, "mIoU (val %)", "Cityscapes", "multi-scale inference")
m = read("mask2former", 1, "mIoU (val %)", "Cityscapes", "multi-scale inference")
result = rank(merge(s, m))
"""),
    ("M4CM-004-CODE", """
s = read("segformer", 3, "mIoU (test %)", "Cityscapes", "Mapillary pretraining")
d = read("decouple", 1, "mIoU (test %)", "Cityscapes", "Mapillary pretraining")
result = rank(merge(s, d))
"""),
])
def test_code_mode_replays_cached_tables_through_the_existing_runner(tmp_path, monkeypatch, case_id, program):
    monkeypatch.setattr(settings, "fulltext_cache_path", tmp_path / "m3-cache.sqlite")

    class Planner:
        async def ainvoke(self, messages):
            request = json.loads(messages[-1].content)
            assert request["question"] and len(request["catalog"]) >= 2
            assert all("rows" not in table for tables in request["catalog"].values() for table in tables)
            return AIMessage(content=json.dumps({"program": program}))

    class Writer:
        async def ainvoke(self, messages):
            request = json.loads(messages[-1].content)
            sources = json.loads(request["context"])["evidence"]
            statements = []
            for line in request["snapshot"].splitlines()[2:]:
                model, _, metric, split, _, score, _, ref = [
                    cell.strip() for cell in line.strip("|").split("|")]
                assert sources[ref.strip("[]")]["quote"].startswith(model)
                statements.append(f"{model} đạt {score} {metric} trên {split} {ref}.")
            return AIMessage(content=json.dumps({"analysis": "\n".join(statements)}))

    monkeypatch.setattr(code_mode, "create_chat_model", lambda **kwargs: Planner())
    monkeypatch.setattr(sandbox, "create_chat_model", lambda **kwargs: Writer())
    monkeypatch.setattr(comparison, "create_chat_model", lambda **kwargs: Writer())
    dataset = yaml.safe_load((HERE / "data" / "m4-code-mode.yaml").read_text(encoding="utf-8"))
    case = next(case for case in dataset["cases"] if case["id"] == case_id)
    with TestClient(sandbox.app) as client:
        outcome = run_case(case, {"ai": client})
    assert outcome["status"] == "PASS", outcome


def test_original_table_verifies_author_from_source_and_split_from_caption():
    paper = CachedDocument("https://example.test/atlas", "arxiv_html", 0,
                           "We introduce AtlasNet, a lightweight network. We use Beacon as a baseline.", [{
        "caption": "Table 2. Cityscapes validation results using single-scale inference.",
        "page": 4,
        "rows": [["Method", "mIoU (%)"], ["Beacon", "99.9"], ["AtlasNet Extra", "97.3"], ["AtlasNet", "83.2"]],
    }])
    program = 'result = rank(read("a", 1, "mIoU (%)", "Cityscapes", "single-scale inference"))'
    rows = execute_program(program, {"a": paper})
    assert [(row.model, row.split, row.score, row.unit) for row in rows] == [
        ("AtlasNet", "validation", 83.2, "%"),
    ]
    evidence = comparison.score_payload(rows, {"a": paper})["evidence"]
    assert evidence[0]["quote"] == "AtlasNet | 83.2"
    assert evidence[0]["authorship_quote"] == "We introduce AtlasNet"
    paper.tables[0]["caption"] = "Table 2. Cityscapes validation and test results using single-scale inference."
    with pytest.raises(ValueError, match="metric and split"):
        execute_program(program, {"a": paper})


def test_cityscapes_extra_data_column_keeps_segfomer_protocols_separate():
    paper = CachedDocument("https://arxiv.org/html/2105.15203", "arxiv_html", 0,
                           "We present SegFormer, a semantic segmentation framework.", [{
        "caption": ("Table 3: Comparison to state of the art methods on Cityscapes test set. "
                    "IM-1K and MV refer to the ImageNet-1K and Mapillary Vistas."),
        "page": None,
        "rows": [["Method", "Encoder", "Extra Data", "mIoU"], ["SETR [50]", "ViT-L", "IM-1K", "81.6"],
                 ["SegFormer", "MiT-B5", "IM-1K", "82.2"], ["SegFormer", "MiT-B5", "IM-1K, MV", "83.1"]],
    }])
    program = 'result = rank(read("s", 1, "mIoU", "Cityscapes", "Extra Data"))'
    rows = execute_program(program, {"s": paper})
    assert {(row.model, row.score, row.rank, row.protocol) for row in rows} == {
        ("SegFormer", 82.2, 1, "Extra Data: IM-1K"),
        ("SegFormer", 83.1, 1, "Extra Data: IM-1K, MV"),
    }


def test_partial_protocol_keeps_backbones_separate_and_source_caption_intact():
    caption = "Table 3: Cityscapes test set. Our method does not use coarse data."
    paper = CachedDocument("https://example.test/paper", "arxiv_html", 0, "", [
        {"caption": caption, "page": None, "rows": [["Method", "Backbone", "mIoU (%)"], ["Ours", "ResNet-101", "82.8"]]},
        {"caption": caption, "page": None, "rows": [["Method", "Backbone", "mIoU (%)"], ["Ours", "Wider-ResNet", "83.7"]]},
    ])
    program = ('a = read("a", 1, "mIoU (%)", "Cityscapes", "does not use coarse data")\n'
               'b = read("a", 2, "mIoU (%)", "Cityscapes", "does not use coarse data")\n'
               'result = rank(merge(a, b))')
    rows = execute_program(program, {"a": paper})
    assert [(row.score, row.rank, row.protocol) for row in rows] == [
        (82.8, 1, "does not use coarse data + Backbone: ResNet-101"),
        (83.7, 1, "does not use coarse data + Backbone: Wider-ResNet"),
    ]
    assert all(item["caption"] == caption for item in comparison.score_payload(rows, {"a": paper})["evidence"])


def test_original_mapillary_case_reads_only_the_source_bound_scores():
    dataset = yaml.safe_load((HERE / "data" / "m4-code-mode.yaml").read_text(encoding="utf-8"))
    step = next(case for case in dataset["cases"] if case["id"] == "M4CM-005-CODE")["steps"][0]
    documents = {p["id"]: CachedDocument(p["source_url"], "original_excerpt", 0, p.get("text", ""), p["tables"])
                 for p in step["body"]["papers"]}
    rows, _ = asyncio.run(code_mode.compare_tables(step["body"]["question"], documents, benchmark="Cityscapes"))
    payload = comparison.score_payload(rows, documents)
    assert payload["rows"] == step["checks"][0]["value"]
    assert "Our method achieves 83.7 in mIoU" in payload["evidence"][0]["protocol_quote"]
    assert "83.1% mIoU" in payload["evidence"][1]["protocol_quote"]


@pytest.mark.parametrize("text", [
    "Cityscapes test set. We do not use a Wider-ResNet pretrained on Mapillary. Our method achieves 83.7 in mIoU.",
    "ADE20K test set. We apply our methods with a stronger backbone Wider-ResNet pretrained on Mapillary. "
    "Our method achieves 83.7 in mIoU.",
    "Cityscapes test set. We apply our methods with a stronger backbone Wider-ResNet pretrained on Mapillary. "
    "Our method achieves 82.8 in mIoU.",
])
def test_mapillary_evidence_rejects_negation_wrong_benchmark_and_wrong_score(text):
    from app.analysis.protocol_evidence import mapillary_quote, requested_cohorts

    assert mapillary_quote(text, "Cityscapes test", ["Method", "Backbone"], ["Ours", "Wider-ResNet"], "83.7") is None
    assert not requested_cohorts("Compare Cityscapes test, excluding Mapillary Vistas pretraining.", "Cityscapes")
