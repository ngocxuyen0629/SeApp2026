import json

from .models import FieldValue, Issue, Profile, QuestionTarget, Reply
from .profile_guidance import QUESTIONS, clarification_reason, open_questions
from .rules import REQUIRED_FIELDS, evaluate_readiness, issue_values, unresolved_required_fields

GUIDANCE = {
    "research_problem": (
        "Một khó khăn cụ thể đang xảy ra",
        "Một điều chưa rõ về nguyên nhân hoặc tác động",
        "Một khác biệt cần đo hoặc so sánh",
    ),
    "target": ("Người học", "Người dạy", "Một nhóm cụ thể khác"),
    "expected_outcome": (
        "Kết quả thực hiện một nhiệm vụ cụ thể",
        "Khả năng tự thực hiện khi không còn hỗ trợ",
        "Một hành vi hoặc trải nghiệm cụ thể cần hiểu rõ",
    ),
    "outcome_measure": (
        "Độ chính xác hoặc chất lượng kết quả",
        "Thời gian, số lần thử hoặc mức độ hoàn thành",
        "Giải thích, quan sát hoặc phỏng vấn để hiểu cách thực hiện",
    ),
    "research_objective": (
        "Mô tả hiện tượng và khó khăn đang xảy ra",
        "Tìm hiểu nguyên nhân hoặc mối quan hệ",
        "So sánh kết quả giữa các điều kiện",
    ),
    "comparison": (
        "Cách làm hoặc điều kiện hiện tại",
        "Một nhóm, thời điểm hoặc hình thức hỗ trợ khác",
        "Không cần so sánh; tập trung mô tả hoặc khám phá",
    ),
    "context": ("Môi trường áp dụng", "Hoạt động cụ thể", "Điều kiện triển khai"),
    "phenomenon_or_intervention": (
        "Cách dùng công nghệ",
        "Hành vi cần quan sát",
        "Hoạt động cần thay đổi",
    ),
    "topic": (
        "Một hoạt động cần tìm hiểu",
        "Một cách sử dụng công nghệ",
        "Một hành vi hoặc hiện tượng cụ thể",
    ),
    "domain": (
        "Lĩnh vực ứng dụng của ý tưởng",
        "Lĩnh vực công nghệ hoặc phương pháp liên quan",
        "Lĩnh vực giao thoa giữa hai bên",
    ),
}


def local_reply(target: QuestionTarget | None, profile: Profile) -> Reply:
    options = list(GUIDANCE.get(target.field, ())) if target else []
    if target and target.reason in {"CONFLICT", "SCOPE", "UNCERTAIN"}:
        options = (
            ["Giữ nội dung này", "Sửa nội dung cụ thể", "Nhờ gợi ý phương án khác"]
            if target.reason == "UNCERTAIN" and target.field in REQUIRED_FIELDS
            else []
        )
    return Reply(
        kind="QUESTION" if target else "REVIEW",
        question=question_text(target, profile) if target else None,
        options=options,
    )


def render_suggestions(options: list[str], *, include_unknown: bool = True) -> str:
    lines = ["Gợi ý để cân nhắc (chưa phải dữ kiện):"]
    lines.extend(f"{index}. {option}" for index, option in enumerate(options, 1))
    if include_unknown:
        lines.append(f"{len(options) + 1}. Chưa biết — hãy gợi ý thêm theo hồ sơ hiện có")
    return "\n".join(lines)


def render_research_suggestions(options: list[str]) -> str:
    sections = []
    for index, option in enumerate(options, 1):
        intro, *details = (part.strip() for part in option.split("•"))
        title, separator, summary = intro.partition(" — ")
        if not separator and not details:
            sections.append(f"{index}. {intro}")
            continue
        blocks = [f"### {index}. {title}"]
        if summary:
            blocks.append(summary)
        bullets = "\n".join(f"- {detail}" for detail in details if detail)
        if bullets:
            blocks.append(bullets)
        sections.append("\n\n".join(blocks))
    return "\n\n".join(sections)


def question_text(
    target: QuestionTarget | None, profile: Profile | None = None, *, option_limit: int = 3
) -> str:
    if target is None:
        return "Dùng /review để xem hồ sơ; /set hoặc /resolve để làm rõ phần còn thiếu."
    if target.reason in {"CONFLICT", "SCOPE"}:
        issues = profile.profile_data.conflicts + profile.profile_data.scope_issues if profile else []
        descriptions = dict.fromkeys(
            issue.description for issue in issues
            if issue.kind == target.reason and issue.status == "OPEN"
            and target.field in issue.affected_fields and issue.description
        )
        return "\n".join([*descriptions, "Bạn muốn giữ hay điều chỉnh phạm vi nào?"])
    if target.reason == "REFINE" and profile:
        value = getattr(profile.profile_data.fields, target.field)
        return (
            f"Đã ghi nhận “{value.value}”. {clarification_reason(target.field, value)}\n"
            + QUESTIONS[target.field]
            + "\n"
            + render_suggestions(list(GUIDANCE.get(target.field, ()))[:option_limit])
            + (
                "\nCó thể /skip để làm rõ sau khi đọc tài liệu."
                if target.field not in REQUIRED_FIELDS
                else ""
            )
        )
    if target.field in REQUIRED_FIELDS and profile:
        fields = profile.profile_data.fields
        value = getattr(fields, target.field)
        if target.reason == "UNCERTAIN":
            return (
                f"Bạn muốn xác nhận hay điều chỉnh “{value.value}” cho {target.field}?\n"
                + render_suggestions(
                    ["Giữ nội dung này", "Sửa nội dung cụ thể", "Nhờ gợi ý phương án khác"][
                        :option_limit
                    ]
                )
                + "\nTrường này cần được chốt trước khi xác nhận hồ sơ."
            )
        anchor = (
            fields.phenomenon_or_intervention.value
            or fields.topic.value
            or fields.research_problem.value
            or fields.context.value
            or fields.domain.value
        )
        context = f" Với ý tưởng “{anchor}”," if anchor else ""
        if target.field == "domain":
            question = context + " bạn muốn đặt nghiên cứu trong lĩnh vực nào?"
            hints = [
                "Lĩnh vực ứng dụng của ý tưởng",
                "Lĩnh vực công nghệ hoặc phương pháp liên quan",
                "Lĩnh vực giao thoa giữa hai bên",
            ]
            meaning = "Lĩnh vực là phạm vi rộng; chủ đề cụ thể sẽ được chốt riêng."
        elif target.field == "topic":
            question = context + " chủ đề cụ thể bạn muốn tập trung là gì?"
            hints = [
                "Một hoạt động cần tìm hiểu",
                "Một cách sử dụng công nghệ",
                "Một hành vi hoặc hiện tượng cụ thể",
            ]
            meaning = "Chủ đề cần cụ thể hơn tên lĩnh vực."
        else:
            question = context + " bạn muốn làm rõ vấn đề nghiên cứu nào?"
            hints = list(GUIDANCE["research_problem"])
            meaning = (
                "Để vấn đề nghiên cứu đủ rõ, hãy nêu khó khăn hoặc hiện tượng cần tìm hiểu: "
                "nhóm nào gặp vấn đề, xảy ra trong bối cảnh nào, và bạn muốn đo hoặc so sánh "
                "điều gì. Tên công nghệ hay giải pháp chưa thay thế được vấn đề nghiên cứu."
            )
        return question.strip() + "\n" + meaning + "\n" + render_suggestions(hints[:option_limit])
    if target.reason == "EXPLORE" and profile:
        fields = profile.profile_data.fields
        anchor = fields.research_problem.value or fields.topic.value or fields.context.value
        if target.field == "research_problem":
            question = (
                f"Với hướng “{anchor}”, bạn muốn giải quyết hoặc tìm hiểu khó khăn cụ thể nào?"
            )
        elif target.field == "target":
            context = fields.context.value or anchor
            question = (
                f"Trong hướng nghiên cứu “{context}”, ai là nhóm bạn muốn tập trung tìm hiểu?"
            )
        elif target.field == "outcome_measure":
            outcome = fields.expected_outcome.value or anchor
            question = (
                f"Với kết quả “{outcome}”, bạn muốn dựa vào dấu hiệu hoặc tiêu chí nào "
                "để đánh giá? Có thể chọn cách quan sát trước, chưa cần chốt thang đo."
            )
        else:
            question = f"Với hướng “{anchor}”: {QUESTIONS[target.field]}"
        return (
            question
            + "\n"
            + render_suggestions(list(GUIDANCE[target.field])[:option_limit])
            + "\nBạn có thể nêu cách khác, nhờ gợi ý thêm hoặc /skip "
            "để làm rõ sau khi đọc tài liệu."
        )
    if target.reason == "UNCERTAIN":
        value = getattr(profile.profile_data.fields, target.field).value if profile else None
        detail = f" “{value}”" if value else " nội dung đã nêu"
        return f"Bạn muốn xác nhận hay điều chỉnh{detail}? (chưa biết)"
    hint = GUIDANCE.get(target.field)
    return QUESTIONS[target.field] + (
        "\n" + render_suggestions(list(hint)[:option_limit]) if hint else " (chưa biết)"
    )


def render_problem_profile(profile: Profile) -> str:
    fields = profile.profile_data.fields
    labels = {
        "topic": "Chủ đề",
        "domain": "Lĩnh vực",
        "research_problem": "Vấn đề nghiên cứu",
        "research_objective": "Mục tiêu",
        "target": "Đối tượng",
        "context": "Bối cảnh",
        "phenomenon_or_intervention": "Hiện tượng hoặc can thiệp",
        "expected_outcome": "Kết quả quan tâm",
        "outcome_measure": "Thước đo",
        "comparison": "Điều kiện so sánh",
        "constraints": "Ràng buộc",
    }
    lines = [
        "Đã lưu Problem Profile. Bạn có thể chuyển sang bước tìm tài liệu."
        if profile.status == "CONFIRMED"
        else "Đủ thông tin để xem lại và xác nhận phạm vi tìm tài liệu."
        if evaluate_readiness(profile).can_confirm
        else "Đây là bản nháp theo thông tin hiện có.",
        "",
        "**Problem Profile**",
        "",
    ]
    for name, label in labels.items():
        field = getattr(fields, name)
        values = field if isinstance(field, list) else [field]
        confirmed = [
            value.value for value in values
            if value.status == "CONFIRMED" and value.value
            and not value.deferred and not value.not_applicable
        ]
        if confirmed:
            lines.append(f"- **{label}** — {', '.join(confirmed)}")
        elif any(value.deferred for value in values):
            lines.append(f"- **{label}** — Để sau")
        else:
            pending = [value.value for value in values if value.value and not value.not_applicable]
            if pending:
                lines.append(f"- **{label}** — {', '.join(pending)} (chưa xác nhận)")
    if not fields.outcome_measure.value and not fields.outcome_measure.deferred and not fields.outcome_measure.not_applicable:
        lines.append("- **Thước đo** — Có thể chọn sau khi đọc tài liệu")
    return "\n".join(lines)


def render_issue(profile: Profile, issue: Issue) -> str:
    existing = [v.value for v in issue_values(profile, issue) if v.value]
    proposal = issue.proposed_value
    proposed = (
        [v.value for v in proposal if v.value] if isinstance(proposal, list)
        else [proposal.value] if isinstance(proposal, FieldValue) and proposal.value else []
    )
    lines = [render_problem_profile(profile), "", "**Phạm vi cần làm rõ**", ""]
    if existing:
        lines.append(f"- Đang lưu: {'; '.join(existing)}")
    if proposed:
        lines.append(f"- Đề xuất thay đổi: {'; '.join(proposed)}")
    if issue.description and issue.description != "Cần làm rõ thay thế hay bổ sung giá trị đã xác nhận.":
        lines.append(f"- Điểm cần làm rõ: {issue.description}")
    return "\n".join(lines)


def decision_question(version: int, decision: Issue | str) -> str:
    if isinstance(decision, Issue):
        alternative = (
            f", **Chọn đề xuất bản {version}** để đổi sang nội dung trên"
            if decision.proposed_value is not None else ""
        )
        return (
            f"Bạn muốn giữ hay điều chỉnh phạm vi? Hãy trả lời **Giữ phạm vi bản {version}**"
            f"{alternative}, hoặc nêu phạm vi bạn muốn sửa."
        )
    return (
        "Bạn xác nhận dùng Problem Profile trên để chuyển sang bước tìm tài liệu chứ? "
        "Hãy trả lời **Xác nhận**, bấm **Confirm profile** trong Understand hoặc nêu phần muốn sửa."
    )


def limit_main_reply(text: str, *, limit: int = 31000) -> tuple[str, bool]:
    encoded = text.encode("utf-8")
    if len(encoded) <= limit:
        return text, False
    preview = encoded[:limit].decode("utf-8", errors="ignore").rsplit("\n", 1)[0]
    return (
        preview + "\n\nHồ sơ dài hơn phần hiển thị trong chat. "
        "Mở Problem Profile để xem đầy đủ trước khi xác nhận.",
        True,
    )


def render_review(profile: Profile) -> str:
    lines = [f"Hồ sơ {profile.id} — version {profile.version} — {profile.status}"]
    for name, value in profile.profile_data.fields.__dict__.items():
        items = value if isinstance(value, list) else [value]
        lines.append(
            f"{name}: "
            + "; ".join(
                f"{v.value or 'chưa có'} [{v.status}/{v.origin}]"
                + (" [để sau]" if v.deferred else "")
                + (" [không áp dụng]" if v.not_applicable else "")
                for v in items
            )
        )
    for issue in profile.profile_data.conflicts + profile.profile_data.scope_issues:
        lines.append(
            f"Issue {issue.id} [{issue.kind}/{issue.status}] "
            f"{issue.affected_fields}: {issue.description}"
        )
    ready = evaluate_readiness(profile)
    lines.append(
        f"can_review={ready.can_review}; can_confirm={ready.can_confirm}; "
        f"search_ready={ready.search_ready}"
    )
    lines.extend(ready.blocking_reasons)
    required = unresolved_required_fields(profile)
    if required:
        lines.append("Các trường bắt buộc chưa chốt: " + ", ".join(required))
    lines.append("CONFIRMED ghi nhận ý người dùng đã chọn; chưa xác minh bằng tài liệu.")
    if ready.can_confirm:
        lines.append(
            "Đủ thông tin để tìm tài liệu khám phá. Research gap và research question "
            "cần đối chiếu bằng chứng; các chi tiết bên dưới có thể làm rõ sau."
        )
    questions = open_questions(profile)
    if questions:
        lines.append("Các điểm còn mở để tìm tài liệu và làm rõ phạm vi:")
        lines.extend(f"- {question}" for question in questions)
    keywords = profile.profile_data.search_keywords.limited()
    labels = {"core_terms": "cốt lõi", "synonyms": "đồng nghĩa", "optional_terms": "bổ sung"}
    terms = [(labels[group], term) for group in labels for term in getattr(keywords, group)]
    if profile.profile_data.keyword_state == "STALE":
        lines.append("Từ khóa đề xuất: cần tạo lại sau khi hồ sơ thay đổi.")
    elif terms:
        lines.append("Từ khóa đề xuất (tối đa 5, tạo theo hồ sơ hiện tại, chưa được duyệt):")
        lines.extend(f"{index}. [{label}] {term}" for index, (label, term) in enumerate(terms, 1))
    else:
        lines.append("Từ khóa đề xuất: chưa có.")
    return "\n".join(lines)


def render_export(profile: Profile) -> str:
    payload = profile.model_dump(mode="json")
    for collection in ("conflicts", "scope_issues"):
        for issue in payload["profile_data"][collection]:
            issue.pop("proposed_value", None)
    payload["profile_data"]["search_keywords"] = (
        profile.profile_data.search_keywords.limited().model_dump()
    )
    payload["profile_data"]["readiness"] = evaluate_readiness(profile).model_dump()
    payload["profile_data"]["unresolved_questions"] = open_questions(profile)
    return json.dumps(payload, ensure_ascii=False, indent=2)
