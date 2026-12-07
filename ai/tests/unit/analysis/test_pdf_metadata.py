import pymupdf
from fastapi.testclient import TestClient

from app.main import app


def test_pdf_metadata_checks_the_visible_title_and_ignores_body_mentions():
    with pymupdf.open() as pdf:
        page = pdf.new_page()
        page.insert_text((40, 90), "A title split across")
        page.insert_text((40, 112), "two PDF lines")
        page.insert_text((40, 510), "A different paper title")
        content = pdf.tobytes()

    with TestClient(app) as client:
        matched = client.post("/api/v1/papers/pdf-metadata", content=content,
                              params={"expectedTitle": "A title split across two PDF lines"})
        wrong_paper = client.post("/api/v1/papers/pdf-metadata", content=content,
                                  params={"expectedTitle": "A different paper title"})

    assert matched.status_code == 200 and matched.json()["titleMatches"] is True
    assert wrong_paper.status_code == 200 and wrong_paper.json()["titleMatches"] is False
