"""Build a weighted similarity graph from an OpenAlex citation sample."""
from collections import defaultdict
from functools import lru_cache
from math import sqrt


def citing_index(references):
    citing = defaultdict(set)
    for paper_id, targets in references.items():
        for target in targets:
            citing[target].add(paper_id)
    return citing


def build_similarity_graph(seed_id, papers, references, witnesses):
    incoming = citing_index({paper_id: references[paper_id] for paper_id in witnesses})
    empty = frozenset()

    @lru_cache(maxsize=None)
    def compare(left, right):
        a, b = references[left], references[right]
        c, d = incoming.get(left, empty), incoming.get(right, empty)
        shared_refs, shared_citers = len(a & b), len(c & d)
        score = (shared_refs / sqrt(len(a) * len(b)) if shared_refs else 0)
        score += shared_citers / sqrt(len(c) * len(d)) if shared_citers else 0
        return {"source": left, "target": right, "score": score, "sharedReferences": shared_refs,
                "sharedCitations": shared_citers}

    def strongest(source, targets, limit):
        edges = [(target, compare(*sorted((source, target)))) for target in targets if target != source]
        return sorted(((target, edge) for target, edge in edges if edge["score"] > 0),
                      key=lambda pair: (-pair[1]["score"], pair[0]))[:limit]

    visible = [seed_id, *(target for target, _ in strongest(seed_id, papers, 39))]
    edges = {}
    for source in visible:
        for _, edge in strongest(source, visible, 3):
            edges[edge["source"], edge["target"]] = edge
    return {
        "papers": [papers[paper_id] for paper_id in visible],
        "edges": list(edges.values()),
        "citationEdges": [
            {"source": source, "target": target}
            for source in visible for target in visible
            if source != target and target in references[source]
        ],
    }
