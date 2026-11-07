# M5 Engine API

Engine Python/LangGraph nhận kết quả M4 dưới dạng JSON, trả gap ứng viên và hồ sơ phản chứng cho M6. Caller chuẩn bị input, xác thực/quyền project, lưu kết quả và quyết định retry. Engine xử lý theo request, không truy cập database hoặc cung cấp idempotency bền vững.

## Chạy local

```powershell
cd ai
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt -c constraints.txt
$env:ANTHROPIC_API_KEY='your-key'
# Cấu hình LLM_MODEL khả dụng trong tài khoản, có tool use và hỗ trợ max_tokens.
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Swagger `/docs`, schema `/openapi.json`, health `/health` tại localhost:8000. Health chỉ xác nhận HTTP hoạt động.

## POST /api/v1/gaps/generate

Ví dụ request minh họa, không phải kết quả nghiên cứu đã kiểm chứng:

```json
{
  "runId": "00000000-0000-0000-0000-000000000001",
  "maxGaps": 5,
  "context": {
    "originalIdea": "Evaluate durable learning with AI-assisted programming",
    "domain": "Education",
    "profileMissing": true
  },
  "papers": [{
    "paperId": "00000000-0000-0000-0000-000000000002",
    "title": "Example immediate learning study",
    "analysisId": "00000000-0000-0000-0000-000000000003",
    "analysisVersion": 1,
    "scope": "FULL_TEXT",
    "relatedWork": {"value": null, "reported": false, "evidenceIds": []},
    "fields": {"methodology": "Immediate post-test", "limitations": "Not Reported"},
    "evidence": [{
      "evidenceId": "00000000-0000-0000-0000-000000000004",
      "field": "methodology",
      "text": "Participants were assessed immediately after the session.",
      "location": "Methods",
      "type": "METHODOLOGY",
      "verificationStatus": "UNVERIFIED"
    }]
  }]
}
```

Điều kiện: 1–20 paper khác nhau; scope ABSTRACT/FULL_TEXT/UPLOADED_PDF; analysisVersion≥1; mỗi paper có ít nhất một evidence. Input tối đa 120.000 byte UTF-8. maxGaps mặc định 5, giới hạn 1–10. Thiếu Limitations hoặc Related Work không tự làm input không hợp lệ.

Nếu M4 có Related Work, caller chuẩn hóa value/reported/evidenceIds và truyền quote thật trong evidence. A kể về B giữ nguồn SECONDARY_REPORT từ A; summary không có quote chỉ là đầu mối câu hỏi. Các field khác của M4 nằm trong fields; context có thể bổ sung profileId/profileVersion/profileData/clarificationStatus.

HTTP200 trả `{schemaVersion,model,promptVersion,graphVersion,warnings,noGapReason,workflowTrace,gaps}`. Mỗi gap có title, description, gapType, claimOrigin, reasoningSummary, knownLimitations, evidenceLinks, questions, potentialDirections và verificationBrief. Có thể trả gaps=[] với noGapReason.

verificationBrief.schemaVersion=1 gồm:

- claim có scope(problem/population/context/method/dataset/outcome).
- premises với evidenceIds và sourceKind DIRECT/SECONDARY_REPORT.
- inferenceSummary và assumptions cần kiểm tra.
- verificationQuestions nhắm CLAIM/PREMISE/ASSUMPTION bằng ID cục bộ.
- refutationCriteria với observation, scopeMatch và effect REFUTE/NARROW/WEAKEN.
- internalComparison và counterEvidenceIds kèm CONTRADICTING evidenceLinks.
- provenance tính từ request: SINGLE_PAPER/CROSS_PAPER, sourcePaperIds, comparedPaperIds, secondaryEvidenceIds.

Questions/directions là đề xuất sơ bộ chưa chấm điểm. Engine không cấp ID database cho gap hoặc status M6. M6 kiểm tra nguồn và phản chứng độc lập, có thể bổ sung câu hỏi/tiêu chí.

## Workflow và lỗi

Graph: tạo ứng viên → đối chiếu → viết brief → validate. Sau compare, Python giữ cố định claim/scope/premises/assumptions/nguồn; LLM viết annotations rồi Python lắp verificationBrief. Tối đa một lần sửa cấu trúc, 4 logical LLM calls. Toàn workflow được retry tối đa một lần cho provider429/500/502/503/504/529, tổng tối đa5 generation attempts; SDK retries tắt. Timeout/nguồn giả/truncation/auth/model lỗi không retry. Retry-After>5s trả lỗi ngay; backoff và retry nằm trong graph deadline. Known counterevidence của bước đối chiếu bắt buộc được giữ trong brief.

| HTTP | Body |
|---|---|
| 200 | Kết quả hợp lệ, có thể 0 gap |
| 413 | GAP_INPUT_TOO_LARGE |
| 422 | Request schema không hợp lệ, detail theo FastAPI |
| 502 | GAP_AI_INVALID_OUTPUT hoặc AI_SERVICE_ERROR |
| 504 | GAP_AI_TIMEOUT |
| 503 | GAP_ENGINE_NOT_READY, GAP_ENGINE_BUSY hoặc GAP_PROVIDER_UNAVAILABLE |
| 502 | GAP_PROVIDER_CONFIGURATION_ERROR (auth/model/provider input configuration) |

Lỗi workflow là JSON top-level `{runId,errorCode,message,graphVersion,workflowTrace}`. Không trả raw provider error. Trace có node/order/attempt/status/timestamps/durationMs/output/errorCode; cap 256.000 byte, output rút gọn có truncated=true. Trace không phải checkpoint; process chết có thể mất trace và không tự resume.

runId chỉ tương quan request/response. Gửi lại cùng runId có thể phát sinh lượt LLM mới; caller kiểm soát retry và lưu trạng thái. Engine chỉ kiểm tra ID nằm trong snapshot, không xác minh quyền sở hữu project.

## Cấu hình

| Biến | Mặc định |
|---|---|
| ANTHROPIC_API_KEY | Cần cấu hình cho provider thật |
| LLM_MODEL | Theo AI runtime hiện có |
| M5_LLM_TIMEOUT_SECONDS | 60 giây/call |
| M5_GRAPH_TIMEOUT_SECONDS | 270 giây/graph |
| M5_LLM_MAX_TOKENS | 8192/call |

Caller/proxy cần thời gian chờ lớn hơn deadline graph. API được tích hợp theo mô hình xác thực/service network của hệ thống gọi; request schema không thay thế kiểm tra quyền project.


## M5 v2 operation

Graph/prompt: m5-langgraph-v2 / m5-gap-v2. Public nghiệp vụ schemaVersion1 giữ nguyên.

GET `/api/v1/gaps/readiness` trả200 khi có cấu hình hợp lệ,503 nếu thiếu/sai. Body `{configured,providerVerified:false,reasons}` không chứa key; readiness không kiểm chứng key/model với provider. `/health` vẫn chỉ là liveness. Cần gọi POST với key/model thật để xác nhận provider hoạt động.

M5_MAX_CONCURRENT_RUNS mặc định2 cho mỗi process; pilot dùng1worker. Hết slot trả503 GAP_ENGINE_BUSY và Retry-After1; không queue. Caller ngắt kết nối thì engine hủy workflow và giải phóng slot (status499 nội bộ); việc hủy không bảo đảm provider chưa tính phí. External cancellation được truyền tiếp, SDK cleanup được giới hạn1s. Caller/proxy timeout cần lớn hơn270s + cleanup/transport overhead.

M5_LLM_MODEL tùy chọn override chỉ M5; bỏ unset để kế thừa LLM_MODEL. Chuỗi trống là cấu hình không hợp lệ. Đọc `.env` theo working directory `ai`; `.env` root không tự được nạp nếu chạy từ `ai`. Các config giới hạn phải dương.

Raw body trần1048576bytes được chặn trước JSON parse cho riêng POST M5, kể cả chunked; lỗi413 sớm có runId:null và trace rỗng. Trần normalized snapshot120000bytes vẫn áp dụng sau schema validation, có runId đã validate. Không cắt bớt evidence ngầm.

Logger app.gaps.runtime xuất JSON metadata từng attempt: runId, invocationId, node, model/versions, duration/status/error, providerRequestId và usage nếu có. Không log prompt/quote/key/raw response. Thiếu token usage giữ null. Trace public giữ giới hạn256000bytes; đây không phải checkpoint.

Chạy service trên mạng nội bộ được kiểm soát; caller vẫn sở hữu auth/project validation/persistence. Không có durable idempotency: gửi lại runId vẫn có thể gọi LLM thêm.


M5 đặt tại app/api/gaps.py và app/gaps/, cấu hình tại app/core/config.py. Chất lượng suy luận của model thật và khả năng chạy container cần được xác nhận trong môi trường triển khai.

## Gọi API

Lưu request mẫu ở trên thành request.json, rồi gọi khi service đã chạy:

```powershell
Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:8000/api/v1/gaps/generate' `
  -ContentType 'application/json' -InFile './request.json'
```

Kiểm tra evidence IDs thuộc input, giữ đúng loại nguồn trực tiếp/gián tiếp, assumptions đầy đủ và tiêu chí phản chứng phù hợp scope. HTTP200 và JSON hợp lệ chưa đủ để xác nhận tính đúng của gap nghiên cứu.
