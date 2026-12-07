from app.papers.schemas import PaperMetadata
from evals.run_m6_search import score


def test_reference_score_counts_a_paper_once_and_an_abstract_separately():
    targets = [
        {"title": "A: Study", "url": "https://arxiv.org/abs/1234.00001"},
        {"title": "Another study", "url": "https://arxiv.org/abs/1234.00002"},
    ]
    papers = [
        PaperMetadata(source_provider="openalex", title="Same topic, different paper"),
        PaperMetadata(source_provider="openalex", title="A Study"),
        PaperMetadata(source_provider="openalex", title="A: Study", abstract_text="The abstract."),
        PaperMetadata(source_provider="openalex", title="Alternate title", doi="10.48550/arXiv.1234.00002"),
    ]

    result = score(papers, targets)

    assert result["recall"] == 1
    assert result["reciprocal_rank"] == 0.5
    assert [(match["rank"], match["has_abstract"]) for match in result["matches"]] == [(2, True), (4, False)]
