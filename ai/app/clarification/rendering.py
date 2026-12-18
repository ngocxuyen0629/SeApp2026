import json
from .models import Composition, FieldValue, GroundedComposition, Issue, Profile, QuestionTarget, Reply
from .profile_guidance import QUESTIONS, is_descriptive_study, open_questions
from .rules import REQUIRED_FIELDS, evaluate_readiness, issue_values
from .web_search import canonicalize_url


def plain_markdown(text):
    """Render plain text from grounded blocks without accepting model-authored links."""
    punctuation = frozenset("\\" + chr(96) + "*_[]<>!#~|")
    def escape_word(word):
        # Escape GFM autolink prefixes without encoding ordinary sentence punctuation.
        for char in ":@.":
            if (char == "@" and "@" in word) or (
                char == ":" and "://" in word
            ) or (char == "." and word.casefold().lstrip("<(").startswith("www.")):
                word = word.replace(char, f"&#{ord(char)};")
        return word

    escaped = "".join(
        "&amp;" if char == "&" else "\\" + char if char in punctuation else char
        for char in text
    )
    # Preserve original whitespace for both paragraphs and inline text.
    result = []
    word = []
    for char in escaped:
        if char.isspace():
            if word:
                result.append(escape_word("".join(word)))
                word.clear()
            result.append(char)
        else:
            word.append(char)
    if word:
        result.append(escape_word("".join(word)))
    return "".join(result)


def supported_sources(block, visible_sources):
    """Resolve only citations with a verbatim excerpt from the supplied source."""
    matches = {}
    for source_id, quote in zip(block.source_ids, block.source_quotes):
        source = visible_sources.get(source_id)
        clean_quote = " ".join(quote.split())
        if source and len(clean_quote) >= 12 and clean_quote in " ".join(source.snippet.split()):
            matches[source_id] = source
    return matches


def render_grounded_answer(answer: GroundedComposition, visible_sources, *, english):
    blocks = []
    for block in answer.answer_blocks:
        references = [
            f"[{source_id}](<{canonicalize_url(source.url)}>)"
            for source_id, source in supported_sources(block, visible_sources).items()
        ]
        if block.source_ids and not references:
            blocks.append("I could not verify this detail." if english else "Mình chưa xác minh được chi tiết này.")
            continue
        text = plain_markdown(block.text)
        blocks.append(f"{text} {' '.join(references)}" if references else text)
    if sum(map(len, blocks)) + 2 * (len(blocks) - 1) > 8000:
        last = blocks.pop()
        kept = []
        length = len(last)
        for block in blocks:
            if length + len(block) + 2 > 8000:
                break
            kept.append(block)
            length += len(block) + 2
        blocks = [*kept, last] if len(last) <= 8000 else []
    return Composition(
        question="\n\n".join(blocks) or None,
        options=[plain_markdown(option) for option in answer.options],
        explanation=plain_markdown(answer.explanation),
        search_keywords=answer.search_keywords,
    )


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


ENGLISH_QUESTIONS = {
    "domain": ("What field would you like to focus on?", "The application area", "The technology or method", "The intersection of both"),
    "topic": ("What specific topic would you like to focus on?", "An activity", "A use of technology", "A behavior or phenomenon"),
    "research_problem": ("What specific problem or open question would you like to investigate?", "A difficulty people face", "An unknown cause or effect", "A difference to measure or compare"),
    "target": ("Who or what would you like to study?", "Learners", "Instructors", "Another specific group"),
    "context": ("In what setting or activity does the problem arise?", "The application setting", "A specific task", "The conditions of use"),
    "expected_outcome": ("What outcome would help answer your research question?", "Task performance", "Independent performance", "A specific behavior or experience"),
    "outcome_measure": ("How could you observe or assess that outcome?", "Accuracy or quality", "Time or completion rate", "Observations or interviews"),
    "research_objective": ("What would you like the study to accomplish?", "Describe the phenomenon", "Investigate causes or relationships", "Compare conditions"),
    "comparison": ("Which conditions would you like to compare?", "Current practice", "A different group or condition", "Explore without a comparison"),
    "phenomenon_or_intervention": ("What would you like to observe or change?", "A use of technology", "A behavior", "An activity"),
    "constraints": ("Which constraints affect the scope of your study?",),
}


def local_reply(target: QuestionTarget | None, profile: Profile, *, language=None) -> Reply:
    if language == "en" and target:
        question, *options = ENGLISH_QUESTIONS[target.field]
        fields = profile.profile_data.fields if profile else None
        value = getattr(getattr(fields, target.field, None), "value", None)
        if target.reason in {"CONFLICT", "SCOPE"}:
            question, options = "Which scope would you like to keep or change?", []
        elif target.reason == "UNCERTAIN":
            detail = f"“{value}”" if value else "this part of the scope"
            question = f"Would you like to confirm or revise {detail}?"
            options = (
                ["Keep it as written", "Revise it", "Suggest another option"]
                if target.field in REQUIRED_FIELDS else []
            )
        elif target.reason == "REFINE" and value:
            question = f"You mentioned “{value}”. {question}"
        elif fields and (target.reason == "EXPLORE" or target.field in REQUIRED_FIELDS):
            anchor = (
                fields.expected_outcome.value if target.field == "outcome_measure"
                else fields.context.value if target.field == "target"
                else None
            ) or fields.phenomenon_or_intervention.value or fields.topic.value or (
                fields.research_problem.value or fields.context.value or fields.domain.value
            )
            if anchor:
                question = f"For your study on “{anchor}”, {question[0].lower() + question[1:]}"
        return Reply(kind="QUESTION", question=question, options=options)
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


def render_suggestions(options: list[str], *, include_unknown: bool = False, language=None) -> str:
    english = language == "en"
    heading = "Angles to consider:" if english else "Một vài góc nhìn để tham khảo:"
    lines = [f"**{heading}**", ""]
    lines.extend(f"{index}. {option}" for index, option in enumerate(options, 1))
    if include_unknown:
        unknown = (
            "I'm not sure — suggest more based on the current profile"
            if english else "Chưa biết — hãy gợi ý thêm theo hồ sơ hiện có"
        )
        lines.append(f"{len(options) + 1}. {unknown}")
    return "\n".join(lines)


def question_text(
    target: QuestionTarget | None, profile: Profile | None = None, *, option_limit: int = 3,
    language=None,
) -> str:
    if language == "en":
        if target is None:
            return "Use /review to see the profile, or /set or /resolve to clarify the remaining details."
        reply = local_reply(target, profile, language=language)
        options = reply.options[:option_limit]
        return reply.question + ("\n\n" + render_suggestions(options, language=language) if options else "")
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
        detail = getattr(value, "clarification_needed", None)
        prefix = f"Đã ghi nhận “{value.value}”. " if getattr(value, "value", None) else ""
        return (
            prefix
            + (f"{detail}\n" if detail else "")
            + QUESTIONS[target.field]
            + "\n\n"
            + render_suggestions(list(GUIDANCE.get(target.field, ()))[:option_limit])
            + (
                "\n\nCó thể /skip để làm rõ sau khi đọc tài liệu."
                if target.field not in REQUIRED_FIELDS
                else ""
            )
        )
    if target.field in REQUIRED_FIELDS and profile:
        fields = profile.profile_data.fields
        value = getattr(fields, target.field)
        if target.reason == "UNCERTAIN":
            return (
                f"Bạn muốn xác nhận hay điều chỉnh “{value.value}” cho {target.field}?\n\n"
                + render_suggestions(
                    ["Giữ nội dung này", "Sửa nội dung cụ thể", "Nhờ gợi ý phương án khác"][
                        :option_limit
                    ]
                )
                + "\n\nTrường này cần được chốt trước khi xác nhận hồ sơ."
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
        return question.strip() + "\n" + meaning + "\n\n" + render_suggestions(hints[:option_limit])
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
            + "\n\n"
            + render_suggestions(list(GUIDANCE[target.field])[:option_limit])
            + "\n\nBạn có thể nêu cách khác, nhờ gợi ý thêm hoặc /skip "
            "để làm rõ sau khi đọc tài liệu."
        )
    if target.reason == "UNCERTAIN":
        value = getattr(profile.profile_data.fields, target.field).value if profile else None
        detail = f" “{value}”" if value else " nội dung đã nêu"
        return f"Bạn muốn xác nhận hay điều chỉnh{detail}? (chưa biết)"
    hint = GUIDANCE.get(target.field)
    return QUESTIONS[target.field] + (
        "\n\n" + render_suggestions(list(hint)[:option_limit]) if hint else " (chưa biết)"
    )


ENGLISH_PROFILE_LABELS = {
    "topic": "Topic",
    "domain": "Domain",
    "research_problem": "Research problem",
    "research_objective": "Objective",
    "target": "Target",
    "context": "Context",
    "phenomenon_or_intervention": "Phenomenon or intervention",
    "expected_outcome": "Expected outcome",
    "outcome_measure": "Measure",
    "comparison": "Comparison",
    "constraints": "Constraints",
}


def render_problem_profile(profile: Profile, *, language=None) -> str:
    english = language == "en"
    fields = profile.profile_data.fields
    labels = ENGLISH_PROFILE_LABELS if english else {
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
    if english:
        status_line = (
            "Problem Profile saved. You can move on to finding papers."
            if profile.status == "CONFIRMED"
            else "There is enough information to review and confirm the literature search scope."
            if evaluate_readiness(profile).can_confirm
            else "This is a draft based on the information so far."
        )
        deferred_text, unconfirmed_text = "Later", "(not confirmed)"
        measure_line = "- **Measure** — Can be chosen after reading the literature"
    else:
        status_line = (
            "Đã lưu Problem Profile. Bạn có thể chuyển sang bước tìm tài liệu."
            if profile.status == "CONFIRMED"
            else "Đủ thông tin để xem lại và xác nhận phạm vi tìm tài liệu."
            if evaluate_readiness(profile).can_confirm
            else "Đây là bản nháp theo thông tin hiện có."
        )
        deferred_text, unconfirmed_text = "Để sau", "(chưa xác nhận)"
        measure_line = "- **Thước đo** — Có thể chọn sau khi đọc tài liệu"
    lines = [status_line, "", "**Problem Profile**", ""]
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
            lines.append(f"- **{label}** — {deferred_text}")
        else:
            pending = [value.value for value in values if value.value and not value.not_applicable]
            if pending:
                lines.append(f"- **{label}** — {', '.join(pending)} {unconfirmed_text}")
    measure = fields.outcome_measure
    if not (is_descriptive_study(profile) or measure.value or measure.deferred or measure.not_applicable):
        lines.append(measure_line)
    return "\n".join(lines)


def render_issue(profile: Profile, issue: Issue, *, language=None) -> str:
    english = language == "en"
    existing = [v.value for v in issue_values(profile, issue) if v.value]
    proposal = issue.proposed_value
    proposed = (
        [v.value for v in proposal if v.value] if isinstance(proposal, list)
        else [proposal.value] if isinstance(proposal, FieldValue) and proposal.value else []
    )
    heading = "**Scope to clarify**" if english else "**Phạm vi cần làm rõ**"
    lines = [render_problem_profile(profile, language=language), "", heading, ""]
    if existing:
        lines.append(f"- {'Currently saved' if english else 'Đang lưu'}: {'; '.join(existing)}")
    if proposed:
        lines.append(f"- {'Proposed change' if english else 'Đề xuất thay đổi'}: {'; '.join(proposed)}")
    if issue.description and issue.description != "Cần làm rõ thay thế hay bổ sung giá trị đã xác nhận.":
        lines.append(f"- {'Point to clarify' if english else 'Điểm cần làm rõ'}: {issue.description}")
    return "\n".join(lines)


def decision_question(version: int, decision: Issue | str, *, language=None) -> str:
    if language == "en":
        if isinstance(decision, Issue):
            alternative = (
                f", **Use proposal version {version}** to switch to the content above"
                if decision.proposed_value is not None else ""
            )
            return (
                f"Would you like to keep or change the scope? Reply **Keep scope version {version}**"
                f"{alternative}, or describe the scope you want to change."
            )
        return (
            "Your Problem Profile has enough detail to search for papers. Review it on the right "
            "and press **Confirm & find papers** (or reply **Confirm**), or describe anything you want to change."
        )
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
        "Hồ sơ đã đủ thông tin để tìm tài liệu. Kiểm tra lại Problem Profile bên phải "
        "rồi bấm **Confirm & find papers** (hoặc trả lời **Xác nhận**), hoặc nêu phần bạn muốn sửa."
    )


def limit_main_reply(text: str, *, limit: int = 31000, language=None) -> tuple[str, bool]:
    encoded = text.encode("utf-8")
    if len(encoded) <= limit:
        return text, False
    preview = encoded[:limit].decode("utf-8", errors="ignore").rsplit("\n", 1)[0]
    notice = (
        "\n\nThe profile is longer than what the chat shows. "
        "Open the Problem Profile to see it in full before confirming."
        if language == "en" else
        "\n\nHồ sơ dài hơn phần hiển thị trong chat. "
        "Mở Problem Profile để xem đầy đủ trước khi xác nhận."
    )
    return preview + notice, True


def render_review(profile: Profile, *, language=None) -> str:
    readiness = evaluate_readiness(profile)
    if language == "en":
        if readiness.search_ready:
            return "The Problem Profile is confirmed. You can move on to finding papers."
        if readiness.can_confirm:
            return (
                "Your Problem Profile has enough detail to search for papers. "
                "Review it on the right and press **Confirm & find papers** (or reply **Confirm**)."
            )
        return "Check the Problem Profile on the right to see what still needs clarification."
    if readiness.search_ready:
        return "Đã xác nhận Problem Profile. Bạn có thể chuyển sang bước tìm tài liệu."
    if readiness.can_confirm:
        return (
            "Hồ sơ đã đủ thông tin để tìm tài liệu. "
            "Kiểm tra lại Problem Profile bên phải rồi bấm **Confirm & find papers** (hoặc trả lời **Xác nhận**)."
        )
    return "Xem Problem Profile bên phải để kiểm tra những điểm còn cần làm rõ."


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
