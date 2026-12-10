"""A deliberately limited deterministic FAKE; never a substitute for live LLM quality."""

import json
import re

from .models import Analysis, Composition, FieldValue, Patch
from .rendering import question_text


class OfflineLlmClient:
    async def analyze(self, context):
        message = context.messages[-1]
        if "là gì" in message.text.lower() or "giải thích" in message.text.lower():
            return Analysis(
                acts=["ASK_EXPLANATION"],
                explanations=[
                    "FAKE/OFFLINE: đối tượng là nhóm người hoặc sự vật bạn muốn nghiên cứu."
                ],
            )
        patches = []
        # Explicit field=value segments provide a reproducible offline rehearsal.
        for name, value in re.findall(
            r"(topic|domain|research_problem|research_objective|target|context|expected_outcome|"
            r"outcome_measure|comparison|phenomenon_or_intervention)=([^;]+)",
            message.text,
        ):
            value = value.strip()
            patches.append(
                Patch(
                    field=name,
                    operation="REPLACE",
                    value=FieldValue(
                        value=value,
                        status="CONFIRMED",
                        origin="USER",
                        source_message_ids=[message.id],
                        source_quotes=[value],
                    ),
                )
            )
        if (
            not patches
            and context.pending_question
            and message.text.lower().strip() in {"chưa biết", "để sau"}
        ):
            name = context.pending_question.field
            if name != "constraints":
                previous = getattr(context.profile.profile_data.fields, name)
                value = previous.model_copy(
                    update={
                        "deferred": True,
                        "source_message_ids": [message.id],
                        "source_quotes": [message.text],
                    }
                )
                patches.append(Patch(field=name, operation="REPLACE", value=value))
        return Analysis(acts=["CORRECT"] if patches else ["ANSWER"], patches=patches)

    async def compose(self, context, target):
        payload = json.loads(context.payload)
        if payload.get("allow_reply"):
            return Composition(
                question="FAKE/OFFLINE: câu trả lời tham khảo từ hồ sơ hiện có.",
                options=[
                    "FAKE: hướng làm rõ vấn đề thực tế từ hồ sơ.",
                    "FAKE: hướng xác định cách đo mục tiêu trong hồ sơ.",
                    "FAKE: hướng so sánh cách hỗ trợ trong bối cảnh đã nêu.",
                ],
            )
        return Composition(
            explanation="FAKE/OFFLINE — dữ liệu diễn tập, chưa gọi LLM.",
            question=question_text(target, context.profile) if target else None,
        )
