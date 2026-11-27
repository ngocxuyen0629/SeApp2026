import json

import httpx
import pytest

from evals.run_m2 import run_case


@pytest.mark.parametrize(
    ("field", "question", "final_status", "status", "failed_path"),
    [
        ("target", "Bạn muốn nghiên cứu nhóm nào?", "CONFIRMED", "PASS", None),
        ("target", "Bạn muốn nghiên cứu nhóm nào?", "MISSING", "FAIL", None),
        ("domain", "Bạn muốn nghiên cứu nhóm nào?", "CONFIRMED", "FAIL", "pendingQuestion.field"),
        ("target", "Bạn muốn đo kết quả ra sao?", "CONFIRMED", "FAIL", "reply.question"),
        ("target", None, "CONFIRMED", "FAIL", "reply.question"),
    ],
)
def test_scripted_answer_requires_matching_question(
    field, question, final_status, status, failed_path
):
    sent = []
    answer = "Học viên chuyển ngành."
    case = {
        "id": "fixture",
        "group": "interactive_clarification",
        "manual": {},
        "steps": [
            {"text": "Mình muốn nghiên cứu phản hồi tự động.", "expect": {}},
            {
                "text": answer,
                "reveal_if": {
                    "pendingQuestion.field": "target",
                    "reply.question": {"contains_any": ["đối tượng", "nhóm nào"]},
                },
                "expect": {"profile.profileData.fields.target.status": "CONFIRMED"},
            },
        ],
    }

    def respond(request):
        body = json.loads(request.content)
        if request.url.path.endswith("/sessions"):
            assert body["originalIdea"] == case["steps"][0]["text"]
            return httpx.Response(201, json={"offline": False, "revision": 0})
        assert body["expectedRevision"] == len(sent)
        sent.append(body["text"])
        return httpx.Response(200, json={
            "revision": len(sent),
            "pendingTurn": None,
            "runStatus": "WAITING_USER",
            "pendingQuestion": {"field": field},
            "reply": {"kind": "REVIEW", "question": question},
            "profile": {"profileData": {"fields": {"target": {"status": final_status}}}},
        })

    with httpx.Client(base_url="http://fixture", transport=httpx.MockTransport(respond)) as client:
        result = run_case(client, case, allow_offline=False)

    assert result["status"] == status
    if failed_path:
        assert sent == [case["steps"][0]["text"]]
        assert result["blocked_step"]["number"] == 2
        assert result["blocked_step"]["failures"][0]["path"] == failed_path
        assert answer not in json.dumps(result, ensure_ascii=False)
    else:
        assert sent == [case["steps"][0]["text"], answer]
        assert "blocked_step" not in result
        assert bool(result["steps"][-1]["failures"]) == (status == "FAIL")
