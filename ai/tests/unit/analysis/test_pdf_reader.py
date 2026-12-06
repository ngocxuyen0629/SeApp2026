import re

import pymupdf

from pdf_reader.tables import read_pdf_structure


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
        _, tables = read_pdf_structure(pdf.tobytes(), re.compile(r"\bMMLU\b"), ["Accuracy"])

    assert tables[0]["rows"] == [
        ["Datasets", "Baseline-A", "Ours-7B"],
        ["MMLU", "77.8", "84.2 ± 0.4"],
        ["MMLU-Pro", "49.5", "55.6"],
    ]
