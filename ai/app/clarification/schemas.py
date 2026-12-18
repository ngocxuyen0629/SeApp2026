"""HTTP contracts and the projection consumed by the SEApp Java backend."""

import json
from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, StrictInt, field_validator, model_validator
from pydantic.alias_generators import to_camel

from .models import FieldName, Message, Profile, Readiness, Reply, Session
from .rendering import render_export
from .rules import issue_fingerprint
from .search import keywords_current, paper_queries, validate_search_keywords

Revision = Annotated[StrictInt, Field(ge=0)]
ProfileVersion = Annotated[StrictInt, Field(ge=1)]
InputText = Annotated[str, Field(min_length=1, max_length=8000)]


class Contract(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")


class CreateSession(Contract):
    session_id: UUID
    original_idea: InputText
    initial_version: ProfileVersion = 1

    @field_validator("original_idea")
    @classmethod
    def meaningful(cls, text):
        if not text.strip():
            raise ValueError("originalIdea cannot be blank")
        return text


class TurnRequest(Contract):
    client_turn_id: UUID
    expected_revision: Revision
    text: InputText

    @field_validator("text")
    @classmethod
    def meaningful(cls, text):
        if not text.strip():
            raise ValueError("text cannot be blank")
        return text


class RetryRequest(Contract):
    client_turn_id: UUID
    expected_revision: Revision


class ActionRequest(Contract):
    command_id: UUID
    expected_revision: Revision
    action: Literal["set", "skip", "review", "confirm", "resolve", "cancel"]
    field: FieldName | None = None
    value: InputText | Annotated[list[InputText], Field(max_length=100)] | None = None
    profile_version: ProfileVersion | None = None
    issue_id: UUID | None = None
    issue_fingerprint: str | None = Field(default=None, pattern=r"^[a-f0-9]{64}$")
    reason: InputText | None = None

    @model_validator(mode="after")
    def valid_action(self):
        allowed = {"command_id", "expected_revision", "action"}
        if self.action == "set":
            allowed.update({"field", "value"})
            if self.field is None or self.value is None:
                raise ValueError("set requires field and value")
            if (self.field == "constraints") != isinstance(self.value, list):
                raise ValueError("Only constraints accepts an array")
            if any(
                not v.strip()
                for v in (self.value if isinstance(self.value, list) else [self.value])
            ):
                raise ValueError("Values cannot be blank")
        elif self.action in {"review", "confirm"}:
            allowed.add("profile_version")
            if self.profile_version is None:
                raise ValueError("review/confirm requires profileVersion")
        elif self.action == "resolve":
            allowed.update({"issue_id", "issue_fingerprint", "reason"})
            if not (
                self.issue_id and self.issue_fingerprint and self.reason and self.reason.strip()
            ):
                raise ValueError("resolve requires issueId, issueFingerprint and reason")
        if self.model_fields_set - allowed:
            raise ValueError("Arguments do not apply to this action")
        return self


class ProfileView(Contract):
    id: UUID
    project_id: UUID
    version: int
    profile_data: dict
    clarification_status: Literal["DRAFT", "IN_PROGRESS", "CLARIFIED", "NEEDS_REVIEW"]
    workflow_status: str
    created_by: str
    created_at: datetime
    updated_at: datetime


class PendingView(Contract):
    client_turn_id: UUID
    phase: str
    attempts_used: int


class QuestionView(Contract):
    question_id: UUID
    field: FieldName
    reason: str
    context_revision: str


class SessionView(Contract):
    session_id: UUID
    project_id: UUID
    revision: int
    run_status: str
    offline: bool
    profile: ProfileView
    readiness: Readiness
    pending_turn: PendingView | None
    pending_question: QuestionView | None
    last_reviewed_version: int | None
    initial_search_query: str | None
    suggested_title: str | None = None
    reply: Reply | None = None
    display_text: str | None = None
    steps: list[str] = Field(default_factory=list)


class MessagePage(Contract):
    items: list[Message]
    next_after_sequence: int


class ProfilePage(Contract):
    items: list[ProfileView]
    next_after_version: int


class ErrorView(Contract):
    error_code: str
    message: str
    session_id: UUID | None = None
    revision: int | None = None
    pending_turn: PendingView | None = None
    details: list[dict] | None = None


def profile_view(profile: Profile, restrictions=()) -> ProfileView:
    payload = json.loads(render_export(profile))
    data = payload["profile_data"]
    # Compatibility projection for LiteratureSearchService, not a second core schema.
    queries = paper_queries(profile, restrictions)
    data["keywords"] = next(iter(queries), "")
    data["search_keywords"]["queries"] = queries
    groups = validate_search_keywords(profile, profile.profile_data.search_keywords, restrictions)
    current = keywords_current(profile) and queries == groups.queries
    data["search_keywords"]["title_lookup"] = current and groups.title_lookup
    data["search_keywords"]["independent"] = current and groups.independent
    topic = profile.profile_data.fields.topic
    data["topic"] = (
        topic.value
        if topic.status == "CONFIRMED" and not topic.deferred and not topic.not_applicable
        else None
    )
    data["user_confirmed_assumptions"] = list(
        dict.fromkeys(
            item.value
            for value in profile.profile_data.fields.__dict__.values()
            for item in (value if isinstance(value, list) else [value])
            if item.value
            and item.status == "CONFIRMED"
            and item.origin == "MIXED"
            and not item.deferred
            and not item.not_applicable
        )
    )
    for collection in ("conflicts", "scope_issues"):
        for issue in data[collection]:
            issue["fingerprint"] = issue_fingerprint(profile, issue["affected_fields"])
    payload["profile_data"] = data
    payload["workflow_status"] = payload.pop("status")
    payload["clarification_status"] = {
        "CONFIRMED": "CLARIFIED",
        "READY_FOR_REVIEW": "IN_PROGRESS",
    }.get(profile.status, profile.status)
    return ProfileView.model_validate(payload)


def pending_view(session: Session) -> PendingView | None:
    pending = session.pending_turn
    return (
        PendingView(
            client_turn_id=pending.client_turn_id,
            phase=pending.phase,
            attempts_used=len(pending.attempts),
        )
        if pending
        else None
    )
