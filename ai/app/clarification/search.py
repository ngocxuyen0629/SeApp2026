"""Build an initial broad query without treating suggestions as confirmed facts."""

from .models import Profile
from .rules import evaluate_readiness


def keywords_current(profile: Profile) -> bool:
    data = profile.profile_data
    return (
        data.keyword_state == "CURRENT"
        and data.keyword_version == profile.version
        and bool(data.search_keywords.limited().core_terms)
    )


def initial_search_query(profile: Profile) -> str | None:
    if not evaluate_readiness(profile).can_confirm:
        return None
    data = profile.profile_data
    if keywords_current(profile):
        keywords = data.search_keywords.limited()
        terms = keywords.core_terms + keywords.synonyms + keywords.optional_terms
    else:
        terms = []
    if not terms:
        fields = data.fields
        terms = [
            value.value
            for value in (fields.topic, fields.target, fields.context)
            if value.status == "CONFIRMED"
            and not value.deferred
            and not value.not_applicable
            and value.value
        ]
    unique = list(dict.fromkeys(term.strip() for term in terms if term.strip()))
    return " ".join(unique) or None
