from app.clarification import search
from app.clarification.models import FieldValue, KeywordGroups, Profile
from app.clarification.schemas import profile_view


def test_profile_projects_the_ordered_queries_instead_of_joining_core(monkeypatch):
    monkeypatch.setattr(search, "evaluate_readiness", lambda _: type("Ready", (), {"can_confirm": True})())
    profile = Profile()
    profile.profile_data.keyword_state = "CURRENT"
    profile.profile_data.keyword_version = 1
    profile.profile_data.search_keywords = KeywordGroups.model_validate({
        "core_terms": ["decision models", "probabilistic decision models", "RAG"],
        "queries": ["probabilistic decision making in RAG", "Bayesian decisions in retrieval-augmented generation",
                    "Probabilistic decision making in RAG"],
    })
    view = profile_view(profile).profile_data
    assert view["keywords"] == "probabilistic decision making in RAG"
    assert view["search_keywords"]["queries"] == [
        "probabilistic decision making in RAG", "Bayesian decisions in retrieval-augmented generation",
    ]


def test_stale_terms_fall_back_to_current_confirmed_topic(monkeypatch):
    monkeypatch.setattr(search, "evaluate_readiness", lambda _: type("Ready", (), {"can_confirm": True})())
    profile = Profile()
    profile.profile_data.keyword_state = "STALE"
    profile.profile_data.search_keywords = KeywordGroups(core_terms=["old topic"])
    profile.profile_data.fields.topic = FieldValue(status="CONFIRMED", value="Current topic")
    assert search.initial_search_query(profile) == "Current topic"


def test_queries_omit_known_private_identifiers_from_model_and_fallback(monkeypatch):
    monkeypatch.setattr(search, "evaluate_readiness", lambda _: type("Ready", (), {"can_confirm": True})())
    profile = Profile()
    profile.profile_data.fields.topic = FieldValue(status="CONFIRMED", value="Retrieval-augmented generation")
    profile.profile_data.fields.research_problem = FieldValue(status="CONFIRMED", value="Decisions in internal Project-Sage")
    profile.profile_data.search_keywords = KeywordGroups(core_terms=["decisions"], queries=["Project Sage decisions"])
    profile.profile_data.keyword_state = "CURRENT"
    profile.profile_data.keyword_version = 1
    view = profile_view(profile, ["Project-Sage"]).profile_data
    assert view["search_keywords"]["queries"] == ["Retrieval-augmented generation"]
    assert view["keywords"] == "Retrieval-augmented generation"
