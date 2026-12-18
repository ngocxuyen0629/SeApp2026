"""Validated domain contracts shared by policy, persistence and adapters."""

import re
from datetime import UTC, datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit
from uuid import UUID, uuid4

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    SecretStr,
    StrictBool,
    StrictInt,
    field_validator,
    model_validator,
)

Counter = Annotated[StrictInt, Field(ge=0)]
Version = Annotated[StrictInt, Field(ge=1)]
Text = Annotated[str, Field(min_length=1, max_length=8000)]
FieldName = Literal[
    "topic",
    "domain",
    "research_problem",
    "research_objective",
    "target",
    "context",
    "phenomenon_or_intervention",
    "expected_outcome",
    "outcome_measure",
    "comparison",
    "constraints",
]
Act = Literal[
    "ANSWER",
    "CORRECT",
    "ASK_EXPLANATION",
    "ASK_SUGGESTIONS",
    "DEFER",
    "REJECT_PROPOSAL",
    "OFF_TOPIC",
]


def now() -> datetime:
    return datetime.now(UTC)


class Model(BaseModel):
    model_config = ConfigDict(extra="forbid", validate_assignment=True)


class FieldValue(Model):
    value: Text | None = None
    status: Literal["MISSING", "INFERRED", "TENTATIVE", "CONFIRMED"] = "MISSING"
    origin: Literal["USER", "AI", "MIXED"] = "USER"
    source_message_ids: list[UUID] = Field(default_factory=list, max_length=100)
    source_quotes: list[Text] = Field(default_factory=list, max_length=100)
    deferred: StrictBool = False
    not_applicable: StrictBool = False
    clarification_needed: Text | None = None

    @model_validator(mode="after")
    def consistent(self):
        if (self.value is None) != (self.status == "MISSING"):
            raise ValueError("MISSING requires null; other statuses require a value")
        if len(self.source_message_ids) != len(self.source_quotes):
            raise ValueError("Each source needs one quote")
        if self.not_applicable and (self.origin == "AI" or not self.source_message_ids):
            raise ValueError("not_applicable requires user evidence")
        return self


class ProfileFields(Model):
    topic: FieldValue = Field(default_factory=FieldValue)
    domain: FieldValue = Field(default_factory=FieldValue)
    research_problem: FieldValue = Field(default_factory=FieldValue)
    research_objective: FieldValue = Field(default_factory=FieldValue)
    target: FieldValue = Field(default_factory=FieldValue)
    context: FieldValue = Field(default_factory=FieldValue)
    phenomenon_or_intervention: FieldValue = Field(default_factory=FieldValue)
    expected_outcome: FieldValue = Field(default_factory=FieldValue)
    outcome_measure: FieldValue = Field(default_factory=FieldValue)
    comparison: FieldValue = Field(default_factory=FieldValue)
    constraints: list[FieldValue] = Field(default_factory=list, max_length=100)

    @model_validator(mode="after")
    def constraint_values(self):
        if any(item.value is None for item in self.constraints):
            raise ValueError("Constraint items require string values")
        return self


class Readiness(Model):
    can_review: StrictBool = False
    can_confirm: StrictBool = False
    search_ready: StrictBool = False
    blocking_reasons: list[Text] = Field(default_factory=list, max_length=100)


class Issue(Model):
    id: UUID = Field(default_factory=uuid4)
    kind: Literal["CONFLICT", "SCOPE"]
    affected_fields: list[FieldName] = Field(min_length=1, max_length=11)
    description: str = Field(default="", max_length=8000)
    fingerprint: str = Field(default="", max_length=64)
    evidence_source_ids: list[UUID] = Field(default_factory=list, max_length=100)
    status: Literal["OPEN", "RESOLVED"] = "OPEN"
    resolution_reason: Text | None = None
    resolution_source_ids: list[UUID] = Field(default_factory=list, max_length=100)
    resolved_by: Literal["USER"] | None = None
    proposed_value: FieldValue | list[FieldValue] | None = None

    @model_validator(mode="after")
    def resolution(self):
        if self.status == "RESOLVED" and not (
            self.resolution_reason and self.resolution_source_ids and self.resolved_by
        ):
            raise ValueError("Resolution requires a user reason and source")
        return self


class KeywordGroups(Model):
    core_terms: list[Text] = Field(default_factory=list, max_length=100)
    synonyms: list[Text] = Field(default_factory=list, max_length=100)
    optional_terms: list[Text] = Field(default_factory=list, max_length=100)
    queries: list[Text] = Field(default_factory=list, max_length=100)
    title_lookup: StrictBool = False
    independent: StrictBool = False

    def limited(
        self, limit: int = 5, *, synonym_limit: int = 3, optional_limit: int = 3
    ) -> "KeywordGroups":
        """Keep bounded, ordered, case-insensitively unique keyword groups."""
        caps = {
            "core_terms": max(0, limit),
            "synonyms": max(0, synonym_limit),
            "optional_terms": max(0, optional_limit),
        }
        selected = {"core_terms": [], "synonyms": [], "optional_terms": []}
        seen = set()
        for group, cap in caps.items():
            for raw in getattr(self, group):
                if len(selected[group]) >= cap:
                    break
                term = raw.strip()
                key = term.casefold()
                if not term or key in seen:
                    continue
                selected[group].append(term)
                seen.add(key)
        queries = {}
        for value in self.queries:
            query = " ".join(value.split())
            if query and len(query) <= 500 and not re.search(r"(?:^|\s)cites:", query, re.I):
                queries.setdefault(query.casefold(), query)
        planned = list(queries.values())[:3]
        return type(self)(
            **selected, queries=planned,
            title_lookup=self.title_lookup and len(planned) == 1,
            independent=self.independent and len(planned) > 1,
        )


class UserExcerpt(Model):
    message_id: UUID
    quote: Annotated[str, Field(min_length=1, max_length=160)]


class StudyDesign(Model):
    kind: Literal["DESCRIPTIVE", "OTHER"]
    evidence: UserExcerpt


class ProfileData(Model):
    schema_version: Annotated[StrictInt, Field(ge=1, le=1)] = 1
    fields: ProfileFields = Field(default_factory=ProfileFields)
    study_design: StudyDesign | None = None
    search_keywords: KeywordGroups = Field(default_factory=KeywordGroups)
    keyword_version: Version | None = None
    keyword_state: Literal["MISSING", "CURRENT", "STALE"] = "MISSING"
    assumptions: list[Text] = Field(default_factory=list, max_length=100)
    conflicts: list[Issue] = Field(default_factory=list, max_length=100)
    scope_issues: list[Issue] = Field(default_factory=list, max_length=100)
    unresolved_questions: list[Text] = Field(default_factory=list, max_length=100)
    readiness: Readiness = Field(default_factory=Readiness)


class Profile(Model):
    id: UUID = Field(default_factory=uuid4)
    project_id: UUID = Field(default_factory=uuid4)
    version: Version = 1
    profile_data: ProfileData = Field(default_factory=ProfileData)
    status: Literal["DRAFT", "IN_PROGRESS", "READY_FOR_REVIEW", "CONFIRMED", "NEEDS_REVIEW"] = (
        "DRAFT"
    )
    created_by: Literal["USER", "AI", "MIXED"] = "USER"
    created_at: datetime = Field(default_factory=now)
    updated_at: datetime = Field(default_factory=now)

    @model_validator(mode="after")
    def payload_limit(self):
        if len(self.model_dump_json().encode("utf-8")) > 65536:
            raise ValueError("Profile exceeds 64 KiB UTF-8")
        return self


class Reply(Model):
    kind: Literal["QUESTION", "SUGGESTIONS", "REVIEW", "NOTICE"] = "NOTICE"
    question: Text | None = None
    options: list[Text] = Field(default_factory=list, max_length=3)
    explanation: str = Field(default="", max_length=16000)


class Message(Model):
    id: UUID = Field(default_factory=uuid4)
    sequence: Version
    role: Literal["USER", "ASSISTANT", "SYSTEM"]
    kind: Literal["CHAT", "LOCAL_EDIT", "LOCAL_RESOLUTION", "CANCEL"] = "CHAT"
    text: Annotated[str, Field(min_length=1, max_length=32768)]
    reply_to: UUID | None = None
    related_profile_id: UUID | None = None
    reply: Reply | None = None
    steps: list[Text] = Field(default_factory=list, max_length=20)
    timestamp: datetime = Field(default_factory=now)

    @model_validator(mode="after")
    def input_limit(self):
        if self.role == "USER" and len(self.text) > 8000:
            raise ValueError("User input exceeds 8000 characters")
        return self


class Patch(Model):
    field: FieldName
    value: FieldValue | list[FieldValue]
    operation: Literal["PROPOSE", "REPLACE", "ACCEPT", "AUGMENT"] = "PROPOSE"

    @model_validator(mode="after")
    def shape(self):
        if (self.field == "constraints") != isinstance(self.value, list):
            raise ValueError("Only constraints accepts a list")
        return self


class WebLookupRequest(Model):
    term: str = Field(min_length=1, max_length=100)
    public_disambiguators: list[Annotated[str, Field(min_length=1, max_length=30)]] = Field(max_length=2)
    question_dependency: str = Field(min_length=1, max_length=300)


class ClarificationFocus(Model):
    field: FieldName
    question: str = Field(min_length=1, max_length=400)


class WebRefinement(Model):
    field: FieldName
    question: Annotated[str, Field(min_length=1, max_length=400)] | None = None
    web_source_ids: list[Annotated[StrictInt, Field(ge=1)]] = Field(default_factory=list, max_length=3)


class WebSource(Model):
    title: str = Field(min_length=1, max_length=160)
    url: str = Field(min_length=1, max_length=600)
    # One bounded excerpt per lookup plus one from the previous turn.
    snippet: str = Field(min_length=1, max_length=3 * 1800 + 2 * len("\n[…]\n"))
    score: Annotated[float, Field(ge=0, le=1)] | None = None

    @field_validator("url")
    @classmethod
    def valid_url(cls, value):
        parsed = urlsplit(value)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or any(c.isspace() or c in '<>\\' for c in value)):
            raise ValueError("Invalid web source URL")
        return value


class PublicTerm(Model):
    quote: Annotated[str, Field(min_length=1, max_length=160)]
    message_id: UUID | None = None
    source_id: str | None = None

    @model_validator(mode="after")
    def one_source(self):
        if (self.message_id is None) == (self.source_id is None):
            raise ValueError("Provide exactly one source for the public term")
        return self


class SourceQuote(Model):
    source_id: str
    quote: Annotated[str, Field(min_length=12, max_length=300)]


class InformationNeed(Model):
    fact: Annotated[str, Field(min_length=1, max_length=300)]
    public_terms: list[PublicTerm] = Field(min_length=1, max_length=4)
    reference: Annotated[str, Field(min_length=1, max_length=120)] | None = None
    prefer_primary: bool = False
    support: SourceQuote | None = None


class ClarificationNeed(Model):
    field: FieldName
    ambiguity: Annotated[str, Field(min_length=1, max_length=300)]


class Analysis(Model):
    study_design: StudyDesign | None = None
    reply_language: Literal["en", "vi"] | None = None
    suggested_title: str | None = Field(default=None, max_length=120)
    acts: list[Act] = Field(default_factory=list, max_length=6)
    patches: list[Patch] = Field(default_factory=list, max_length=100)
    conflicts: list[Issue] = Field(default_factory=list, max_length=100)
    scope_issues: list[Issue] = Field(default_factory=list, max_length=100)
    explanations: list[Text] = Field(default_factory=list, max_length=100)
    clarification_focus: ClarificationFocus | None = None
    web_lookup: WebLookupRequest | None = None
    web_call_id: str | None = Field(default=None, min_length=1, max_length=128)
    web_refinement: WebRefinement | None = None
    grounding_query: str | None = Field(default=None, min_length=1, max_length=160)

    clarification_need: ClarificationNeed | None = None
    information_needs: list[InformationNeed] = Field(default_factory=list, max_length=2)
    restricted_terms: list[UserExcerpt] = Field(default_factory=list, max_length=30)
    reuse_source_ids: list[str] = Field(default_factory=list, max_length=3)

    @field_validator("suggested_title", mode="before")
    @classmethod
    def normalize_suggested_title(cls, value):
        if value is None or not isinstance(value, str):
            return value
        cleaned = " ".join(value.split()).strip(" \"'“”‘’`").rstrip(".").strip()
        return cleaned[:120] if cleaned else None

    @model_validator(mode="after")
    def payload_limit(self):
        if len(self.model_dump_json().encode("utf-8")) > 65536:
            raise ValueError("Analysis exceeds 64 KiB UTF-8")
        return self


class QuestionTarget(Model):
    field: FieldName
    reason: Literal["CONFLICT", "SCOPE", "MISSING", "UNCERTAIN", "EXPLORE", "REFINE"]
    context_revision: str = Field(min_length=1, max_length=64)
    question_id: UUID = Field(default_factory=uuid4)


class Attempt(Model):
    episode: Counter
    logical_call: Literal["ANALYZE", "ANALYZE_WEB", "COMPOSE"]
    attempt: Version
    outcome: Literal["STARTED", "SUCCESS", "ERROR", "UNKNOWN"] = "STARTED"
    input_tokens: Counter | None = None
    output_tokens: Counter | None = None
    error_type: str | None = Field(default=None, max_length=100)
    error_code: str | None = Field(default=None, max_length=100)
    provider_error_type: str | None = Field(default=None, max_length=100)
    http_status: int | None = Field(default=None, ge=100, le=599)
    elapsed_ms: float | None = Field(default=None, ge=0)


class PendingTurn(Model):
    client_turn_id: UUID
    message_id: UUID
    base_profile_id: UUID
    base_profile_version: Version
    phase: Literal["ANALYZE", "COMPOSE"] = "ANALYZE"
    status: Literal["PENDING", "COMPLETED", "CANCELLED"] = "PENDING"
    analysis: Analysis | None = None
    candidate: Profile | None = None
    attempts: list[Attempt] = Field(default_factory=list)
    last_error: str | None = Field(default=None, max_length=8000)


class PendingDecision(Model):
    profile_version: Version
    assistant_message_id: UUID
    issue_id: UUID | None = None
    issue_fingerprint: str | None = None


class Session(Model):
    id: UUID = Field(default_factory=uuid4)
    current_profile: Profile = Field(default_factory=Profile)
    project_id: UUID | None = None
    revision: Counter = 0
    original_idea: str = Field(default="", max_length=8000)
    reply_language: Literal["en", "vi"] | None = None
    suggested_title: str | None = Field(default=None, max_length=120)
    pending_turn: PendingTurn | None = None
    pending_question: QuestionTarget | None = None
    asked_questions: list[QuestionTarget] = Field(default_factory=list)
    recent_messages: list[Message] = Field(default_factory=list, max_length=6)
    source_messages: list[Message] = Field(default_factory=list)
    question_count: Counter = 0
    user_message_count: Counter = 0
    run_status: Literal["WAITING_USER", "PROCESSING", "PAUSED", "FAILED", "COMPLETED"] = (
        "WAITING_USER"
    )
    last_reviewed_version: Version | None = None
    pending_decision: PendingDecision | None = None

    @model_validator(mode="after")
    def project_matches(self):
        if self.project_id is None:
            object.__setattr__(self, "project_id", self.current_profile.project_id)
        elif self.project_id != self.current_profile.project_id:
            raise ValueError("Session and profile project IDs must match")
        return self


class LocalCommand(Model):
    command_id: UUID = Field(default_factory=uuid4)
    raw_text: Text
    name: Literal[
        "set", "resolve", "review", "confirm", "cancel", "retry", "profile", "export", "skip"
    ]
    arguments: dict[str, str | list[str]] = Field(default_factory=dict)


class Composition(Model):
    explanation: str = Field(default="", max_length=16000)
    question: Text | None = None
    options: list[Text] = Field(default_factory=list, max_length=3)
    search_keywords: KeywordGroups = Field(default_factory=KeywordGroups)

    @model_validator(mode="after")
    def payload_limit(self):
        if len(self.model_dump_json().encode("utf-8")) > 32768:
            raise ValueError("Composition exceeds 32 KiB UTF-8")
        return self


class AnswerBlock(Model):
    text: Text
    source_ids: list[Annotated[StrictInt, Field(ge=1)]] = Field(max_length=3)
    source_quotes: list[Annotated[str, Field(min_length=1, max_length=300)]] = Field(max_length=3)


class GroundedComposition(Model):
    answer_blocks: list[AnswerBlock] = Field(min_length=1, max_length=12)
    explanation: str = Field(default="", max_length=16000)
    options: list[Text] = Field(default_factory=list, max_length=3)
    search_keywords: KeywordGroups = Field(default_factory=KeywordGroups)


class TurnResult(Model):
    session: Session
    display_text: str = Field(max_length=32768)
    reply: Reply | None = None
    steps: list[Text] = Field(default_factory=list, max_length=20)


class LlmContext(Model):
    messages: list[Message] = Field(default_factory=list)
    source_index: dict[UUID, Message] = Field(default_factory=dict)
    system_prompt: str = ""
    payload: str = ""
    phase: Literal["analyze", "compose"] = "analyze"
    visible_sources: dict[int, WebSource] = Field(default_factory=dict)
    profile: Profile | None = None
    pending_question: QuestionTarget | None = None

    @model_validator(mode="after")
    def sources_match(self):
        if any(key != message.id for key, message in self.source_index.items()):
            raise ValueError("Invalid source index")
        return self


class Settings(Model):
    api_key: SecretStr | None = None
    offline: StrictBool = False
    model: str = "gpt-6-luna"
    m2_model: str | None = None
    base_url: str | None = None
    label: str = "LIVE"
    compose_questions: StrictBool = False
    web_request_budget: Annotated[int, Field(ge=0)] = 8
    web_search_enabled: StrictBool = False
    web_search_api_key: SecretStr | None = None
    max_questions: Counter = 8
    max_user_messages: Counter = 20
    max_input_chars: Version = 8000
    max_context_chars: Version = 24000
    max_profile_bytes: Version = 65536
    max_analysis_bytes: Version = 65536
    max_reply_bytes: Version = 32768
    timeout_seconds: Version = 60
    analyze_output_tokens: Version = 4096
    compose_output_tokens: Version = 2048

    @field_validator("base_url")
    @classmethod
    def valid_base_url(cls, value):
        if value is None:
            return None
        parsed = urlsplit(value)
        secure = parsed.scheme == "https"
        # Docker Desktop resolves this name to the host gateway; it is as local as loopback.
        local = parsed.scheme == "http" and parsed.hostname in {
            "localhost", "127.0.0.1", "::1", "host.docker.internal"
        }
        if (
            not (secure or local)
            or not parsed.hostname
            or parsed.username is not None
            or parsed.password is not None
            or parsed.query
            or parsed.fragment
            or any(c.isspace() for c in value)
        ):
            raise ValueError("base_url must be HTTPS (or HTTP loopback), without credentials/query")
        # Accessing port also rejects malformed/out-of-range port numbers.
        _ = parsed.port
        return value.rstrip("/")

    def require_api_key(self) -> str:
        if self.offline:
            raise ValueError("FAKE offline mode cannot call the LLM gateway")
        if self.api_key is None:
            raise ValueError("LLM_API_KEY is required for API operations")
        return self.api_key.get_secret_value()
