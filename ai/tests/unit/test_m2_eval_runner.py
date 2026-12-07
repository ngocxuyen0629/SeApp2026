import json
from pathlib import Path
import subprocess
import sys

import httpx
import pytest

from evals.run_m2 import check_state, run_case


def test_alternatives_allow_an_equivalent_field_but_require_all_its_conditions():
    expected = {"any_of": [
        {"topic.value": "LongBench v2", "topic.status": "CONFIRMED"},
        {"context.value": "LongBench v2", "context.status": "CONFIRMED"},
    ]}
    assert not check_state({"context": {"value": "LongBench v2", "status": "CONFIRMED"}}, expected)
    assert check_state({"topic": {"value": "LongBench v2", "status": "TENTATIVE"},
                        "context": {"value": "LongBench", "status": "CONFIRMED"}}, expected)


def test_eval_cli_can_be_run_by_path_from_repo_root():
    root = Path(__file__).resolve().parents[3]
    result = subprocess.run(
        [sys.executable, "ai/evals/run_m2.py", "--help"],
        cwd=root, capture_output=True, text=True, check=True,
    )
    assert "--base-url" in result.stdout


@pytest.mark.parametrize(
    ("decisions", "expected_replies", "profile_status", "status"),
    [
        ([True], ["answer"], "CONFIRMED", "PASS"),
        ([False, True], ["repair", "answer"], "CONFIRMED", "PASS"),
        ([False, False, False], ["repair", "retry"], "CONFIRMED", "FAIL"),
        ([False, True], ["repair"], "PREMATURE", "FAIL"),
        ([True], ["answer"], "MISSING", "FAIL"),
        ([], [], "CONFIRMED", "ERROR"),
    ],
)
def test_interactive_case_withholds_answer_until_the_question_matches(
    decisions, expected_replies, profile_status, status
):
    opening = "Mình muốn nghiên cứu phản hồi tự động."
    answer = "Học viên chuyển ngành."
    repair = "Phần đó mình chưa quyết. Bạn cần mình nói thêm gì?"
    retry = "Mình vẫn chưa rõ bạn cần thông tin gì."
    names = {"repair": repair, "retry": retry, "answer": answer}
    field = "profile.profileData.fields.target.status"
    case = {
        "id": "fixture",
        "group": "interactive_clarification",
        "manual": {},
        "steps": [
            {"text": opening, "expect": {field: "MISSING"}},
            {"text": answer, "askbench": {
                "criterion": "Ask who the study will include.",
                "repairs": [repair, retry],
            }, "expect": {field: "CONFIRMED"}},
        ],
    }
    sent = []
    judged = []

    def respond(request):
        body = json.loads(request.content)
        if request.url.path.endswith("/sessions"):
            assert body["originalIdea"] == opening
            return httpx.Response(201, json={"offline": False, "revision": 0})
        assert body["expectedRevision"] == len(sent)
        sent.append(body["text"])
        questions = ["Bạn đo thành công ra sao?", "Bạn muốn mời ai tham gia?", "Bạn dùng công cụ gì?"]
        confirmed = (sent[-1] == answer and profile_status == "CONFIRMED"
                     or sent[-1] == repair and profile_status == "PREMATURE")
        question = questions[min(len(sent) - 1, 2)]
        return httpx.Response(200, json={
            "revision": len(sent),
            "pendingTurn": None,
            "runStatus": "WAITING_USER",
            "pendingQuestion": {"field": "domain"},
            "reply": {"question": question},
            "displayText": f"{question}\nBạn có thể trả lời theo ý mình.",
            "profile": {"profileData": {"fields": {
                "target": {"status": "CONFIRMED" if confirmed else "MISSING"},
            }}},
        })

    def judge(criterion, transcript):
        assert criterion == "Ask who the study will include."
        assert answer not in json.dumps(transcript, ensure_ascii=False)
        assert transcript[-1]["text"].endswith("Bạn có thể trả lời theo ý mình.")
        verdict = decisions[len(judged)]
        judged.append(transcript[-1]["text"])
        return {"matches": verdict, "reason": "Mock semantic verdict"}

    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(respond)) as client:
        result = run_case(client, case, allow_offline=False, judge=judge if decisions else None)

    assert result["status"] == status
    assert sent == [opening, *(names[name] for name in expected_replies)]
    if "answer" not in expected_replies:
        assert answer not in json.dumps(result, ensure_ascii=False)
    if status == "FAIL" and expected_replies == ["repair", "retry"]:
        assert len(result["question_judgments"]) == 3
        assert result["blocked_step"]["number"] == 2
    if status == "PASS":
        assert result["question_judgments"][-1]["matches"] is True
