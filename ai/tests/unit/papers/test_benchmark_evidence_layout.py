import pymupdf

from app.papers.benchmark_evidence import linked_table_result, read_pdf_structure, verification_dataset
from app.papers.benchmark_sota import table_sources


def test_pdf_preserves_model_columns_above_a_dataset_row():
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_text((45, 70), "Table 2. Accuracy comparison across datasets.")
        for x, label in [(45, "Datasets"), (145, "Baseline-A"), (235, "Ours-7B")]:
            page.insert_text((x, 92), label)
        page.insert_text((190, 106), "English")
        for y, dataset, first, second in [(122, "MMLU", "77.8", "84.2 ± 0.4"),
                                          (134, "MMLU-Pro", "49.5", "55.6")]:
            for x, value in [(45, dataset), (145, first), (235, second)]:
                page.insert_text((x, y), value)
        _, tables = read_pdf_structure(pdf.tobytes(), "MMLU", ["Accuracy"])

    assert tables[0]["rows"] == [
        ["Datasets", "Baseline-A", "Ours-7B"],
        ["MMLU", "77.8", "84.2 ± 0.4"],
        ["MMLU-Pro", "49.5", "55.6"],
    ]


def test_table_sources_preserve_scope_raw_score_and_model_column():
    table = {
        "caption": "Table 2. Accuracy comparison across datasets.",
        "scope": "English",
        "page": 9,
        "rows": [
            ["Datasets", "Baseline-A", "Ours-JFT | (ViT-H/14)"],
            ["ImageNet", "77.8", "88.55 ± 0.04"],
            ["ImageNet ReaL", "49.5", "55.6"],
        ],
    }
    sources = table_sources(table, {"title": "Vision Transformer"}, "https://example.com/paper.pdf")

    assert (sources[0]["model"], sources[0]["column"], sources[0]["score"], sources[0]["page"]) == (
        "ViT-H/14 (Ours)", "ImageNet", "88.55", 9,
    )
    assert "Ours-JFT | (ViT-H/14)" in sources[0]["text"]
    assert "88.55 ± 0.04" in sources[0]["text"]
    assert "English" in sources[0]["text"]


def test_linked_table_evidence_uses_author_column_and_exact_dataset():
    import re

    table = {
        "caption": "Table 2. Accuracy comparison across datasets.",
        "scope": "Official evaluation",
        "rows": [
            ["Datasets", "Baseline-A", "Ours-JFT | (ViT-H/14)"],
            ["ImageNet ReaL", "49.5", "55.6"],
            ["ImageNet", "77.8", "88.55 ± 0.04"],
        ],
    }
    evidence = linked_table_result(table, verification_dataset("ImageNet"), re.compile("Accuracy"), None)
    assert evidence["metric_values"] == {"Accuracy": "88.55 ± 0.04"}
    assert "77.8" not in evidence["text"]
    assert "ReaL" not in evidence["text"]


def test_table_sources_keep_method_row_qualifiers_and_ignore_parameter_count_as_score():
    table = {
        "caption": "Table 4: Linear evaluation on ImageNet-1k.",
        "page": None,
        "rows": [
            ["Method", "Arch.", "Data", "#param.", "linear | val"],
            ["DINOv2", "ViT-g/14", "LVD-142M", "1100", "86.5"],
        ],
    }
    source, = table_sources(table, {"title": "DINOv2: Learning Robust Visual Features"}, "https://example.com/paper")

    assert source["score"] == "86.5"
    assert "Arch. | ViT-g/14" in source["text"]
    assert "Data | LVD-142M" in source["text"]
