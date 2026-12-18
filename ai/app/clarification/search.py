"""Build an initial broad query without treating suggestions as confirmed facts."""

from .models import KeywordGroups, Profile
from .rules import evaluate_readiness
from .web_search import contains_restricted_term


def keywords_current(profile: Profile) -> bool:
    data = profile.profile_data
    return (
        data.keyword_state == "CURRENT"
        and data.keyword_version == profile.version
        and bool(data.search_keywords.limited().queries)
    )


def paper_queries(profile: Profile, restrictions=()) -> list[str]:
    if not evaluate_readiness(profile).can_confirm:
        return []
    data = profile.profile_data
    if keywords_current(profile):
        queries = validate_search_keywords(profile, data.search_keywords, restrictions).queries
        if queries:
            return queries
    elif data.keyword_state == "CURRENT" and data.keyword_version == profile.version:
        # Existing confirmed profiles already display and store this single query.
        legacy_terms = data.search_keywords.limited().core_terms
        legacy = " ".join(legacy_terms)
        if legacy and not contains_restricted_term(legacy, restrictions):
            return [legacy]
    fields = data.fields
    for field in (fields.research_problem, fields.topic):
        if field.status == "CONFIRMED" and not field.deferred and not field.not_applicable:
            queries = KeywordGroups(queries=[field.value or ""]).limited().queries
            if queries and not contains_restricted_term(queries[0], restrictions):
                return queries
    return []


def validate_search_keywords(profile: Profile, groups: KeywordGroups, restrictions=()) -> KeywordGroups:
    planned = groups.limited()
    planned.queries = [query for query in planned.queries if not contains_restricted_term(query, restrictions)]
    planned.title_lookup = planned.title_lookup and bool(planned.queries)
    planned.independent = planned.independent and len(planned.queries) > 1
    if planned.title_lookup:
        fields = profile.profile_data.fields
        title = planned.queries[0]
        supported = any(
            field.status == "CONFIRMED" and not field.deferred and not field.not_applicable
            and title.casefold() in " ".join((field.value or "").split()).casefold()
            for field in (fields.research_problem, fields.topic, fields.research_objective)
        )
        if not supported:
            planned.queries = []
            planned.title_lookup = False
    return planned


def initial_search_query(profile: Profile) -> str | None:
    return next(iter(paper_queries(profile)), None)
