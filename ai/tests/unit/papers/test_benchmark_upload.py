import asyncio

from fastapi.testclient import TestClient
import pymupdf
from pydantic import SecretStr
import pytest

from app.core.config import settings
from app.main import app
from app.papers import benchmark_baseline_vision, benchmark_docling, benchmark_models, benchmark_vision
from app.papers import benchmark_search as search


@pytest.fixture
def client(monkeypatch):
    monkeypatch.setattr(settings, "clarification_service_key", SecretStr("upload-test"))

    async def forbidden(*args, **kwargs):
        pytest.fail("upload must not discover papers or download a public copy")

    async def no_model(*args, **kwargs):
        return {"results": []}

    async def no_images(*args, **kwargs):
        return []

    async def select_tables(_client, candidates, *_args):
        return {page['id']: ('table', None) for page in candidates}

    monkeypatch.setattr(search, "scholar", forbidden)
    monkeypatch.setattr(search.arxiv, "download", forbidden)
    monkeypatch.setattr(search.open_copies, "read_document", forbidden)
    monkeypatch.setattr(benchmark_models, "_json", no_model)
    monkeypatch.setattr(benchmark_models, "decide", select_tables)
    monkeypatch.setattr(benchmark_vision, "read_images", no_images)
    return TestClient(app)


def post_pdf(client, pdf, benchmark="gsm-8k", key="upload-test"):
    return client.post("/api/v1/papers/benchmark-upload", params={"benchmark": benchmark}, content=pdf,
                       headers={"Content-Type": "application/pdf", "X-Service-Key": key})


@pytest.mark.parametrize('available', [True, False])
def test_startup_loads_configured_docling_before_accepting_requests(monkeypatch, tmp_path, caplog, available):
    called = []

    def initialize(models_path):
        called.append(models_path)
        if not available:
            raise RuntimeError('missing weights')

    monkeypatch.setattr(settings, 'm3_docling_models_path', tmp_path)
    monkeypatch.setattr(benchmark_docling, '_initialize', initialize, raising=False)
    with TestClient(app) as client:
        assert called == [tmp_path]
        assert client.get('/health').status_code == 200
    assert ('docling.preload status=unavailable' in caplog.text) is not available


@pytest.fixture
def results_pdf():
    with pymupdf.open() as pdf:
        pdf.set_metadata({"title": "A demonstration of arithmetic reasoning"})
        for number, (dataset, protocol, score) in enumerate([
            ("GSM8K", "zero-shot prompting", "80.1"), ("GSM8K", "few-shot prompting", "81.0"),
            ("GSM8K", "", "88.2"), ("MATH", "zero-shot prompting", "90.5"),
        ], 1):
            page = pdf.new_page()
            page.insert_text((70, 50), "arXiv:2402.03300v3" if number == 1 else "Results")
            label = f"Table {number}. {dataset} arithmetic reasoning results"
            page.insert_text((70, 100), f"{label} using {protocol}." if protocol else f"{label}.")
            page.insert_text((70, 135), "Model")
            page.insert_text((270, 135), "Accuracy test (%)")
            page.insert_text((70, 152), "StudyNet (Ours)")
            page.insert_text((270, 152), score)
        return pdf.tobytes()


def test_uploaded_pdf_uses_shared_extraction_without_discovery(client, results_pdf):
    response = post_pdf(client, results_pdf)
    assert response.status_code == 200
    body = response.json()
    assert body["read_status"] == "readable"
    assert body["metadata"] == {"title": "A demonstration of arithmetic reasoning", "doi": None,
                                "arxiv_id": "2402.03300"}
    assert body["evidence"]["benchmark"] == "GSM8K"
    assert "StudyNet" in body["full_text"]
    rows = body["evidence"]["results"]
    assert {(row["score"], row["page"], row["protocol"], row["source_url"]) for row in rows} == {
        ("80.1", 1, "zero-shot prompting", "uploaded-pdf"),
        ("81.0", 2, "few-shot prompting", "uploaded-pdf"),
    }
    provisional, = body["evidence"]["visual_observations"]
    assert (provisional["score"], provisional["page"]) == ("88.2", 3)
    assert any("protocol" in reason.lower() for reason in body["review_reasons"])


def test_rejects_request_without_authorized_service_key(client):
    assert post_pdf(client, b"%PDF-", key="invalid").status_code == 401


def test_distinguishes_unreadable_and_no_score_pdfs(client):
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((70, 90), "A paper with no measurements")
        plain = pdf.tobytes()
        encrypted = pdf.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="reader")

    wrong = post_pdf(client, b"plain text")
    assert wrong.status_code == 422
    assert post_pdf(client, b"%PDF-truncated").json()["read_status"] == "unreadable"
    assert post_pdf(client, encrypted).json()["read_status"] == "encrypted"
    readable = post_pdf(client, plain).json()
    assert readable["read_status"] == "readable"
    assert readable["evidence"]["status"] == "not_found"


def test_upload_reuses_papers_clef_and_docling_with_upload_provenance(client, monkeypatch):
    with pymupdf.open() as pdf:
        for _ in range(4):
            page = pdf.new_page()
            page.insert_text((70, 90), 'Table 1. WebArena task success rate results.')
        data = pdf.tobytes()

    async def clef(_client, pages, *_args):
        assert [page['id'] for page in pages] == [1, 2, 3, 4]
        return {2: ('table', None), 3: ('table', None), 4: ('table', None)}

    async def docling(pdf, selected):
        assert pdf == data and selected == [2, 3]
        return [{'caption': 'Table 1: Task success rate on WebArena test set', 'page': 2, 'anchor': 'page=2',
                 'rows': [['Method', 'SR (%)'], ['StudyNet (ours)', '32.8']]}]

    async def no_vision(*args, **kwargs):
        pytest.fail('verified Docling result should bypass Luna')

    monkeypatch.setattr(benchmark_models, 'decide', clef)
    monkeypatch.setattr(benchmark_baseline_vision, 'read_docling_tables', docling)
    monkeypatch.setattr(benchmark_vision, 'read_images', no_vision)
    evidence = post_pdf(client, data, benchmark='WebArena').json()['evidence']
    assert [(row['score'], row['page'], row['source_url']) for row in evidence['results']] == [
        ('32.8', 2, 'uploaded-pdf'),
    ]


def test_image_only_page_enters_visual_review(client, monkeypatch):
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_image(pymupdf.Rect(20, 20, 200, 160), pixmap=page.get_pixmap())
        image_pdf = pdf.tobytes()
    called_pages = []

    async def images(plan, query, pages, *, model_name=None):
        assert model_name is None
        called_pages.extend(page["page"] for page in pages)
        return [{"paper_id": pages[0]["paper_id"], "dataset": "GSM8K", "model": "ImageNet example",
                 "metric": "Accuracy", "score": "88.2", "unit": "%", "owned": True}]

    monkeypatch.setattr(benchmark_vision, "read_images", images)
    body = post_pdf(client, image_pdf).json()
    assert body["read_status"] == "image_only"
    assert called_pages == [1]
    assert body["evidence"]["results"] == []
    assert body["evidence"]["visual_observations"][0]["score"] == "88.2"


def test_keeps_verified_rows_when_optional_model_work_times_out(client, results_pdf, monkeypatch):
    from app.papers import benchmark_upload

    async def slow_model(*args, **kwargs):
        await asyncio.sleep(5)

    monkeypatch.setattr(benchmark_models, "_json", slow_model)
    monkeypatch.setattr(benchmark_upload, "UPLOAD_TIMEOUT_SECONDS", 1)
    body = post_pdf(client, results_pdf).json()
    assert body["read_status"] == "timeout"
    assert body["evidence"]["partial"]
    assert {row["score"] for row in body["evidence"]["results"]} == {"80.1", "81.0"}


def test_structured_row_takes_precedence_over_model_duplicate(client, results_pdf, monkeypatch):
    async def repeat_table_rows(prompt, payload, **kwargs):
        paper_id, paper = next(iter(payload["papers"].items()))
        rows = []
        for index, source in enumerate(paper["sources"]):
            for score, setup in [("80.1", "zero-shot prompting"), ("81.0", "few-shot prompting")]:
                if "StudyNet (Ours) |" not in source or score not in source:
                    continue
                rows.append({"paper_id": paper_id, "source": index, "model": "StudyNet (Ours)",
                             "metric": "Accuracy", "split": "test", "score": score, "unit": "%",
                             "direction": "higher", "protocol": f"using {setup}",
                             "quote": source, "protocol_quote": f"using {setup}"})
        return {"results": rows}

    monkeypatch.setattr(benchmark_models, "_json", repeat_table_rows)
    body = post_pdf(client, results_pdf).json()
    assert {(row["model"], row["score"], row["protocol"]) for row in body["evidence"]["results"]} == {
        ("StudyNet", "80.1", "zero-shot prompting"), ("StudyNet", "81.0", "few-shot prompting"),
    }
    assert body["evidence"]["visual_observations"][0]["unit"] == "%"


def test_dataset_columns_keep_only_author_measurements_when_the_split_is_missing(client):
    with pymupdf.open() as pdf:
        pdf.set_metadata({"title": "StudyNet: A mathematical reasoning study"})
        page = pdf.new_page()
        for x, text in [(50, "Model"), (160, "Size")]:
            page.insert_text((x, 90), text)
        for x, text in [(220, "GSM8K"), (280, "MATH")]:
            page.insert_text((x, 105), text)
        page.insert_text((90, 120), "Chain-of-Thought Reasoning")
        for x, text in [(50, "StudyNet-RL"), (160, "7B"), (222, "88.2%"), (282, "51.7%")]:
            page.insert_text((x, 135), text)
        for x, text in [(50, "ExternalNet"), (160, "7B"), (222, "88.3%"), (282, "51.8%")]:
            page.insert_text((x, 150), text)
        page.insert_text((90, 165), "Tool-Integrated Reasoning")
        for x, text in [(50, "StudyNet-RL"), (160, "7B"), (222, "86.7%"), (282, "58.8%")]:
            page.insert_text((x, 180), text)
        page.insert_text((50, 215), "Table 5. Performance of StudyNet using two reasoning methods. Scores are Top1 accuracy.")
        data = pdf.tobytes()
    evidence = post_pdf(client, data).json()["evidence"]
    assert evidence["results"] == []
    assert {(row["model"], row["score"], row["protocol"], row["unit"], row["page"])
            for row in evidence["visual_observations"]} == {
        ("StudyNet-RL 7B", "88.2", "Chain-of-Thought Reasoning", "%", 1),
        ("StudyNet-RL 7B", "86.7", "Tool-Integrated Reasoning", "%", 1),
    }


def test_upload_reviews_figure_when_other_pages_already_have_verified_tables(client, results_pdf, monkeypatch):
    with pymupdf.open() as mixed, pymupdf.open(stream=results_pdf) as tables:
        mixed.insert_pdf(tables, from_page=0, to_page=1)
        figure = mixed.new_page()
        figure.insert_text((70, 100), "Figure 1. GSM8K accuracy results")
        figure.insert_text((70, 135), "StudyNet with tools: 91.4%")
        data = mixed.tobytes()

    async def read_figure(plan, query, pages, **kwargs):
        return [{"paper_id": page["paper_id"], "dataset": "GSM8K", "model": "StudyNet with tools",
                 "metric": "Accuracy", "score": "91.4", "unit": "%", "owned": True}
                for page in pages if page["page"] == 3]

    monkeypatch.setattr(benchmark_vision, "read_images", read_figure)
    evidence = post_pdf(client, data).json()["evidence"]

    assert {(row["score"], row["page"]) for row in evidence["results"]} == {("80.1", 1), ("81.0", 2)}
    assert [(row["model"], row["score"], row["page"]) for row in evidence["visual_observations"]] == [
        ("StudyNet with tools", "91.4", 3),
    ]


def test_upload_reads_only_the_requested_dataset_from_a_shared_metric_table(client, monkeypatch):
    with pymupdf.open() as pdf:
        pdf.set_metadata({"title": "StudyNet evaluates arithmetic reasoning"})
        page = pdf.new_page()
        page.insert_text((50, 80), "Table 1. GSM8K and MATH arithmetic reasoning results using zero-shot prompting.")
        page.insert_text((218, 116), "GSM8K")
        page.insert_text((392, 116), "MATH")
        for x, label in [(50, "Model"), (190, "Accuracy test (%)"), (365, "Accuracy test (%)")]:
            page.insert_text((x, 132), label)
        for x, value in [(50, "StudyNet (Ours)"), (220, "80.1"), (392, "90.5")]:
            page.insert_text((x, 149), value)
        data = pdf.tobytes()

    async def mislabeled_text_measurement(prompt, payload, **kwargs):
        if payload["benchmark"] != "GSM8K":
            return {"results": []}
        paper_id, paper = next(iter(payload["papers"].items()))
        for index, source in enumerate(paper["sources"]):
            if "StudyNet (Ours)" in source and "90.5" in source and "|" not in source:
                return {"results": [{"paper_id": paper_id, "source": index, "model": "StudyNet",
                                     "metric": "Accuracy", "split": "test", "score": "90.5", "unit": "number",
                                     "direction": "higher", "protocol": "zero-shot prompting",
                                     "quote": source, "protocol_quote": "using zero-shot prompting"}]}
        return {"results": []}

    monkeypatch.setattr(benchmark_models, "_json", mislabeled_text_measurement)
    body = post_pdf(client, data).json()
    assert [(row["score"], row["page"]) for row in body["evidence"]["results"]] == [("80.1", 1)]
    assert body["evidence"]["visual_observations"] == []
    math = post_pdf(client, data, benchmark="MATH").json()["evidence"]
    assert [(row["score"], row["page"]) for row in math["results"]] == [("90.5", 1)]


@pytest.mark.parametrize(("protocols", "expected"), [
    (["GSM8K arithmetic reasoning test"], [""]),
    (["zero-shot prompting", "few-shot prompting"], ["zero-shot prompting", "few-shot prompting"]),
])
def test_table_and_figure_readings_share_provisional_score_without_merging_protocols(
    client, results_pdf, monkeypatch, protocols, expected,
):
    async def reread_table(plan, query, pages, **kwargs):
        return [{"paper_id": page["paper_id"], "dataset": "GSM8K", "model": "StudyNet (Ours)",
                 "metric": "Accuracy", "score": "88.2", "unit": "%", "owned": True, "protocol": protocol}
                for page in pages if page["page"] == 3 for protocol in protocols]

    monkeypatch.setattr(benchmark_vision, "read_images", reread_table)
    evidence = post_pdf(client, results_pdf).json()["evidence"]
    provisional = evidence["visual_observations"]

    assert [row["protocol"] for row in provisional] == expected
    assert {(row["model"], row["score"], row["page"]) for row in provisional} == {
        ("StudyNet", "88.2", 3),
    }


def post_suggestions(client, pdf, key="upload-test"):
    return client.post("/api/v1/papers/benchmark-suggestions", content=pdf,
                       headers={"Content-Type": "application/pdf", "X-Service-Key": key})


def test_suggestions_only_include_benchmarks_grounded_in_result_tables(client):
    with pymupdf.open() as pdf:
        prose = pdf.new_page()
        prose.insert_text((50, 50), "Related work mentions Cityscapes, CIFAR-10, and ImageNet-1K.")
        page = pdf.new_page()
        page.insert_text((50, 80), "Table 1. Mathematical reasoning results. All values are accuracy (%).")
        for x, heading in [(50, "Model"), (150, "GSM8K"), (260, "MATH"), (370, "SVAMP"), (480, "S-VAMP")]:
            page.insert_text((x, 116), heading)
        for x, cell in [(50, "StudyNet"), (150, "80.1"), (260, "85.6"), (370, "65.3"), (480, "58.1")]:
            page.insert_text((x, 135), cell)
        later = pdf.new_page()
        later.insert_text((50, 80), "Table 2. Accuracy results on OrchardQA benchmark.")
        for y, values in [(116, ("Model", "Accuracy (%)")), (135, ("StudyNet", "85.7"))]:
            for x, cell in zip((50, 225), values):
                later.insert_text((x, y), cell)
        later.insert_text((50, 260), "Table 3. Accuracy results on GSM-8K.")
        for y, values in [(300, ("Model", "Accuracy (%)")), (318, ("StudyNet", "80.9"))]:
            for x, cell in zip((50, 225), values):
                later.insert_text((x, y), cell)
        data = pdf.tobytes()

    response = post_suggestions(client, data)
    assert response.status_code == 200
    assert response.json() == [
        {"benchmark": "GSM8K", "page": 2},
        {"benchmark": "MATH", "page": 2},
        {"benchmark": "SVAMP", "page": 2},
        {"benchmark": "S-VAMP", "page": 2},
        {"benchmark": "OrchardQA", "page": 3},
    ]


def test_suggestions_reject_invalid_upload_and_return_empty_without_results(client):
    with pymupdf.open() as pdf:
        pdf.new_page().insert_text((50, 50), "We mention GSM8K and MATH in this abstract.")
        readable = pdf.tobytes()
        encrypted = pdf.tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="reader")

    assert post_suggestions(client, readable, key="invalid").status_code == 401
    assert post_suggestions(client, b"not a PDF").status_code == 422
    assert post_suggestions(client, encrypted).status_code == 422
    assert post_suggestions(client, readable).json() == []


def test_suggestions_find_the_benchmark_when_it_starts_the_table_caption(client, results_pdf):
    assert post_suggestions(client, results_pdf).json() == [
        {"benchmark": "GSM8K", "page": 1},
        {"benchmark": "MATH", "page": 4},
    ]


def test_upload_keeps_punctuation_in_unknown_benchmark_identity(client):
    with pymupdf.open() as pdf:
        for number, (dataset, score) in enumerate([("SVAMP", "80.1"), ("S-VAMP", "91.5")], 1):
            page = pdf.new_page()
            page.insert_text((50, 80), f"Table {number}. {dataset} benchmark evaluation results using zero-shot prompting.")
            for y, values in [(116, ("Model", "Accuracy test (%)")), (132, ("StudyNet (Ours)", score))]:
                for x, cell in zip((50, 225), values):
                    page.insert_text((x, y), cell)
        data = pdf.tobytes()

    svamp = post_pdf(client, data, benchmark="SVAMP").json()["evidence"]
    variant = post_pdf(client, data, benchmark="S-VAMP").json()["evidence"]

    assert [(row["score"], row["page"]) for row in svamp["results"]] == [("80.1", 1)]
    assert [(row["score"], row["page"]) for row in variant["results"]] == [("91.5", 2)]
