import asyncio

from app.papers import search_nodes as search
from app.papers.schemas import ProfileSearchRequest
from app.papers.workflow import search_profile


def test_profile_search_uses_each_scope_and_deduplicates(monkeypatch):
    async def scopes(profile, *, for_metadata):
        assert for_metadata and profile['fields']['topic'] == 'agents and planners separately'
        return [{'query': 'browser agents'}, {'query': 'decision planners'}]

    async def search_papers(query, limit, page, *, from_publication_date):
        rows = [('shared', 'Both topics'), (query, query)]
        return [search._scholar._to_metadata({'paperId': pid, 'title': title}) for pid, title in rows]

    monkeypatch.setattr(search, 'search_profiles', scopes)
    monkeypatch.setattr(search._scholar, 'search', search_papers)
    result = asyncio.run(search_profile(ProfileSearchRequest(
        query='starting query', fields={'topic': 'agents and planners separately'})))
    assert [paper.external_id for paper in result] == ['shared', 'browser agents', 'decision planners']
