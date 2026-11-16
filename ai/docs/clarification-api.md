# Tài liệu API module clarification

Phiên bản module: **0.2.0**. Tài liệu đối chiếu với `ai/app/clarification/api.py`, `api_models.py`, `api_runtime.py` và [OpenAPI](http://localhost:8000/openapi.json).

Module thực hiện M2 — Problem Clarification: nhận ý tưởng nghiên cứu, hỏi đáp làm rõ, tạo/chỉnh sửa/xác nhận Problem Profile có phiên bản và cung cấp truy vấn tìm kiếm ban đầu. Backend Java gọi API nội bộ này sau khi kiểm tra quyền truy cập dự án của người dùng.

## 1. Khởi động và cấu hình

Từ root repo, chuyển vào thư mục `ai/`, dùng Python 3.12 và cài dependency của service AI (module clarification nằm trong cùng tiến trình):

```powershell
cd ai
pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Cấu hình trong `.env` ở root repo, `ai/.env` hoặc biến môi trường. Không ghi khóa thật vào tài liệu hoặc source code.

| Biến | Cách sử dụng |
|---|---|
| `CLARIFICATION_SERVICE_KEY` | Khóa nội bộ, cấu hình cùng giá trị ở module và backend Java. Bắt buộc để gọi API nghiệp vụ |
| `CLARIFICATION_DATA_DIR` | Thư mục lưu phiên, mặc định `data`; nên dùng đường dẫn tuyệt đối/volume khi triển khai |
| `CLARIFICATION_OFFLINE` | `false` mặc định; đặt `true` để thử cơ chế bằng đầu vào `field=value` và không gọi LLM |
| `LLM_BASE_URL` | Base URL OpenAI-compatible của 9Router, thường kết thúc bằng `/v1` |
| `LLM_API_KEY` | Khóa 9Router dùng cho mọi module LLM |
| `LLM_MODEL` | Model ID dùng chung, ví dụ `gpt-6-luna` |
| `CLARIFICATION_TIMEOUT_SECONDS` | Tổng ngân sách mỗi phase, mặc định 60 giây, gồm retry/backoff |
| `CLARIFICATION_COMPOSE_QUESTIONS` | Cấu hình compose; trường bắt buộc và các chi tiết tìm kiếm vẫn được hỗ trợ khi giá trị là `false` |

Biến môi trường ưu tiên hơn `.env`. Service tự đọc `.env` ở thư mục làm việc hoặc thư mục cha. Thay đổi cấu hình cần khởi động lại tiến trình.

Ví dụ bật chế độ thử trên PowerShell, dùng một khóa nội bộ mới cho môi trường thử:

```powershell
$env:CLARIFICATION_SERVICE_KEY = [guid]::NewGuid().ToString('N')
$env:CLARIFICATION_OFFLINE = 'true'
python -m uvicorn app.main:app --port 8000
```

Backend/client phải sử dụng đúng giá trị khóa của tiến trình server. Chế độ offline chỉ kiểm tra cơ chế lưu, hỏi đáp và API; không đánh giá khả năng hiểu tiếng Việt.

## 2. Địa chỉ và xác thực

Địa chỉ server mặc định:

```text
http://localhost:8000
```

Base path nghiệp vụ:

```text
/api/v1/clarification/projects/{project_id}/sessions
```

Trong tài liệu, `BASE` là URL đầy đủ gồm địa chỉ server và base path trên; `SESSION` là `BASE/{session_id}`. Thay `{project_id}` và `{session_id}` bằng UUID thật, không gửi nguyên dấu ngoặc nhọn.

Mọi request nghiệp vụ cần header:

```http
X-Service-Key: <CLARIFICATION_SERVICE_KEY>
Content-Type: application/json
```

GET không cần `Content-Type`. Khóa này khác với `LLM_API_KEY` và JWT của người dùng. Frontend gọi Java; Java giữ khóa nội bộ và kiểm tra project thuộc user trước mỗi lời gọi. Module kiểm tra liên kết session–project đã lưu, nhưng không truy vấn database của nhóm để xác nhận project tồn tại hoặc thuộc user nào.

Request dùng camelCase như `sessionId`, `expectedRevision`, `profileVersion`. Một số cấu trúc lõi lồng bên trong giữ snake_case, ví dụ `readiness.search_ready`, `profile.profileData.search_keywords`, `source_message_ids`. Giữ nguyên tên trường và enum được trả về.

API trả trực tiếp JSON của module; **không bọc trong `ApiResponse.data` của Java**. Backend có thể bọc lại khi trả về frontend.

## 3. Danh sách endpoint

| Method | URL | Chức năng | Gọi LLM | Thành công |
|---|---|---|---|---|
| GET | `/health` | Kiểm tra tiến trình HTTP | Không | 200 |
| POST | `BASE` | Tạo/mở lại một phiên bằng session ID ổn định | Không | 201 |
| GET | `SESSION` | Lấy trạng thái hiện tại để hiển thị/khôi phục giao diện | Không | 200 |
| POST | `SESSION/turns` | Gửi ý tưởng hoặc câu trả lời, cập nhật hồ sơ và nhận câu hỏi tiếp theo | Có thể; một số câu xác nhận xử lý local | 200 |
| POST | `SESSION/actions` | Chỉnh sửa, bỏ qua, review, xác nhận, resolve issue hoặc hủy lượt | Không | 200 |
| POST | `SESSION/retry` | Tiếp tục phase của lượt đang chờ | Có thể | 200 |
| GET | `SESSION/messages` | Lấy lịch sử hội thoại theo sequence | Không | 200 |
| GET | `SESSION/profiles` | Lấy các snapshot hồ sơ theo version | Không | 200 |

Các URL hỗ trợ khi chạy standalone: `/docs` để thử bằng Swagger, `/openapi.json` để lấy contract và `/redoc` để đọc schema. Trong Swagger, nhập khóa qua nút **Authorize**. Đây là tài liệu tự động, không phải các thao tác nghiệp vụ bổ sung.

## 4. Response trạng thái phiên

POST tạo phiên, GET phiên, POST turns/actions/retry đều trả `SessionView`.

| Trường | Ý nghĩa |
|---|---|
| `sessionId`, `projectId` | Định danh phiên và dự án đã gắn với phiên |
| `revision` | Revision hiện tại của trạng thái phiên; lấy giá trị này cho request cập nhật kế tiếp |
| `runStatus` | Trạng thái runtime, ví dụ WAITING_USER, PROCESSING, PAUSED, FAILED, COMPLETED |
| `offline` | `true` nếu đang dùng chế độ giả lập |
| `profile` | Snapshot Problem Profile hiện tại; cấu trúc ở mục 12 |
| `readiness` | Điều kiện review/confirm/tìm tài liệu và các lý do chặn |
| `pendingTurn` | `null` hoặc lượt xử lý chưa hoàn tất: clientTurnId, phase, attemptsUsed |
| `pendingQuestion` | `null` hoặc metadata câu hỏi: questionId, field, reason, contextRevision |
| `lastReviewedVersion` | Version đã review và còn hiệu lực; có thể `null` |
| `initialSearchQuery` | Truy vấn tìm kiếm ban đầu hoặc `null` nếu chưa đủ dữ kiện |
| `reply` | Phản hồi có cấu trúc: kind, question, options, explanation; có thể `null` |
| `displayText` | Nội dung diễn đạt để hiển thị; có thể `null`, không dùng để parse trạng thái |

`reply.kind` có thể là QUESTION, SUGGESTIONS, REVIEW hoặc NOTICE. `reply.options` tối đa 3 lựa chọn; UI có thể thêm lựa chọn “chưa biết”. Lựa chọn gợi ý chưa được coi là dữ kiện đã xác nhận. `pendingQuestion` chứa định danh/đích hỏi; nội dung diễn đạt nằm ở `reply.question`.

Ví dụ **response rút gọn** sau một lượt hỏi; các field profile và metadata nguồn được lược bớt để dễ đọc. Số revision/version chỉ minh họa, không dùng làm hằng số khi gọi API:

```json
{
  "sessionId": "22222222-2222-4222-8222-222222222222",
  "projectId": "11111111-1111-4111-8111-111111111111",
  "revision": 5,
  "runStatus": "WAITING_USER",
  "offline": false,
  "profile": {
    "id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    "projectId": "11111111-1111-4111-8111-111111111111",
    "version": 2,
    "clarificationStatus": "IN_PROGRESS",
    "workflowStatus": "IN_PROGRESS"
  },
  "readiness": {
    "can_review": false,
    "can_confirm": false,
    "search_ready": false,
    "blocking_reasons": ["MISSING:domain", "UNCONFIRMED:domain"]
  },
  "pendingTurn": null,
  "pendingQuestion": {
    "questionId": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    "field": "domain",
    "reason": "MISSING",
    "contextRevision": "<context hash>"
  },
  "lastReviewedVersion": null,
  "initialSearchQuery": null,
  "reply": {
    "kind": "QUESTION",
    "question": "Bạn muốn đặt nghiên cứu trong lĩnh vực nào?",
    "options": ["Giáo dục", "Công nghệ giáo dục"],
    "explanation": "Cần làm rõ lĩnh vực để định hướng tìm tài liệu."
  },
  "displayText": "Bạn muốn đặt nghiên cứu trong lĩnh vực nào?"
}
```

**Revision khác profile version.** Một lượt có thể ghi nhiều bước và tăng revision nhiều lần. Profile version chỉ tăng khi có snapshot mới; review có thể tăng revision mà giữ nguyên version. Luôn lấy cả hai từ response, không tự cộng 1 ở client.

## 5. GET /health/clarification — kiểm tra tiến trình

Không cần xác thực, không có body.

```http
GET http://localhost:8000/health/clarification
```

Response 200, ví dụ server live:

```json
{"status": "ok", "module": "clarification", "offline": false}
```

Health không gọi provider hoặc kiểm tra ổ đĩa; 200 không chứng minh LLM key/model hợp lệ hay storage đã ghi được.

## 6. POST BASE — tạo phiên

**Chức năng:** tạo session, gắn project UUID và ý tưởng gốc, lưu snapshot đầu tiên. Backend cấp `sessionId` và giữ lại ID này để retry request tạo phiên an toàn.

| Body | Kiểu | Bắt buộc | Mô tả |
|---|---|---|---|
| `sessionId` | UUID | Có | ID ổn định do caller cấp; có thể dùng AgentRun ID |
| `originalIdea` | string | Có | 1–8000 ký tự, không chỉ khoảng trắng |
| `initialVersion` | integer ≥ 1 | Không | Version snapshot đầu tiên, mặc định 1 |

```json
{
  "sessionId": "22222222-2222-4222-8222-222222222222",
  "originalIdea": "Tôi muốn nghiên cứu trợ lý AI hỗ trợ sinh viên tự kiểm tra lời giải lập trình.",
  "initialVersion": 1
}
```

Trả 201 và SessionView, thường có revision 0, profile DRAFT, chưa có reply. **Tạo phiên chưa phân tích ý tưởng**; gửi `originalIdea` qua `/turns` ở bước tiếp theo.

Gửi lại cùng sessionId/project/ý tưởng/initialVersion trả phiên hiện tại với 201, không tạo phiên mới. Cùng ID nhưng ý tưởng hoặc initialVersion khác trả 409 SESSION_ID_REUSED; session thuộc project khác trả 404.

Với project đã có hồ sơ, backend phải quản lý version không trùng trong project. Ưu tiên tiếp tục cùng phiên; module không tự truy vấn PostgreSQL để biết version lớn nhất.

## 7. GET SESSION — đọc và khôi phục phiên

**Chức năng:** lấy SessionView mới nhất sau tải lại trang, lỗi mạng hoặc xung đột revision. Không cần body hoặc query parameter.

```http
GET http://localhost:8000/api/v1/clarification/projects/11111111-1111-4111-8111-111111111111/sessions/22222222-2222-4222-8222-222222222222
X-Service-Key: <service key>
```

Nếu `pendingTurn` khác null, giao diện cho người dùng retry/cancel. Nếu phiên đang bị một request khác khóa, GET cũng có thể trả 409 SESSION_BUSY; đợi rồi đọc lại. Phiên cũ chưa lưu structured reply có thể có `reply=null`; các lượt mới sẽ có metadata này.

## 8. POST SESSION/turns — gửi ý tưởng hoặc câu trả lời

Khi đủ thông tin, `displayText` chứa Problem Profile và câu hỏi xác nhận. Gửi **Xác nhận** bằng lượt chat thông thường với `expectedRevision` của phiên đang hiển thị. Khi có xung đột, `displayText` hướng dẫn **Giữ phạm vi bản N** hoặc **Chọn đề xuất bản N** nếu có phương án thay thế. Xem `readiness.search_ready` để biết hồ sơ đã được xác nhận và đủ điều kiện tìm tài liệu.

**Chức năng:** nhận một tin nhắn người dùng, phân tích dữ kiện, cập nhật hồ sơ, chọn câu hỏi và diễn đạt phản hồi. Lượt đầu gửi lại ý tưởng gốc; lượt sau gửi câu trả lời bằng ngôn ngữ tự nhiên.

| Body | Kiểu | Mô tả |
|---|---|---|
| `clientTurnId` | UUID | ID của thao tác gửi; giữ nguyên khi gửi lại cùng tin nhắn |
| `expectedRevision` | integer ≥ 0 | Revision vừa nhận; không nhận boolean hoặc chuỗi số |
| `text` | string | 1–8000 ký tự, không chỉ khoảng trắng |

```json
{
  "clientTurnId": "33333333-3333-4333-8333-333333333333",
  "expectedRevision": 0,
  "text": "Tôi muốn nghiên cứu trợ lý AI hỗ trợ sinh viên tự kiểm tra lời giải lập trình."
}
```

Trả 200 và SessionView mới. Hiển thị `reply`, cập nhật `profile`, và lưu `revision` mới. Nếu có lựa chọn, có thể gửi chính nội dung lựa chọn qua `text`; không gửi trạng thái CONFIRMED do client tự dựng.

Gửi lại lượt đã thành công với cùng ID/text không gọi lại LLM. API trả trạng thái/reply hiện tại nhất, kể cả khi đã có lượt mới hơn. Cùng ID nhưng text khác hoặc ID của lượt đã hủy trả 409 TURN_ID_REUSED. Khi lượt đang pending, dùng `/retry` hoặc action cancel; gửi lại `/turns` trả 409 TURN_PENDING.

Một lượt có thể dùng analyze và compose; không mặc định có đúng một LLM request. Khi hết thời gian/lỗi model, đọc thông tin pending trong response lỗi và xử lý theo mục 10.

## 9. POST SESSION/actions — thao tác hồ sơ

Endpoint này nhận **một action mỗi request**, không gọi LLM. Mọi action cần ba thuộc tính chung:

| Body | Kiểu | Mô tả |
|---|---|---|
| `commandId` | UUID | ID ổn định cho một thao tác, dùng lại khi retry cùng thao tác |
| `expectedRevision` | integer ≥ 0 | Revision hiện tại |
| `action` | enum | set / skip / review / confirm / resolve / cancel |

Chỉ gửi thuộc tính áp dụng cho action đó. Ví dụ `skip` không nhận `field` hoặc `value`; thuộc tính thừa, kể cả null tường minh ở sai action, có thể bị từ chối 422. Các ví dụ revision dưới đây minh họa từng thao tác độc lập.

### 9.1. set — sửa một trường

Ghi giá trị do người dùng chủ động nhập, giữ nguồn USER và tạo snapshot nếu hồ sơ thay đổi. Sửa sau review làm review cũ hết hiệu lực; sửa hồ sơ đã xác nhận chuyển sang NEEDS_REVIEW.

```json
{
  "commandId": "44444444-4444-4444-8444-444444444444",
  "expectedRevision": 5,
  "action": "set",
  "field": "target",
  "value": "Sinh viên năm nhất học lập trình"
}
```

Các field hợp lệ:

| Field | Nội dung |
|---|---|
| `topic` | Chủ đề nghiên cứu |
| `domain` | Lĩnh vực |
| `research_problem` | Vấn đề hoặc điều chưa biết cần nghiên cứu |
| `research_objective` | Mục tiêu nghiên cứu |
| `target` | Đối tượng |
| `context` | Bối cảnh |
| `phenomenon_or_intervention` | Hiện tượng/can thiệp/giải pháp cần khảo sát |
| `expected_outcome` | Khía cạnh kết quả cần tìm hiểu |
| `outcome_measure` | Dấu hiệu/tiêu chí quan sát kết quả |
| `comparison` | Điều kiện đối chiếu |
| `constraints` | Danh sách ràng buộc |

`constraints` nhận array chuỗi và **thay toàn bộ danh sách**; các field còn lại nhận chuỗi không rỗng. Dùng array rỗng để xóa danh sách constraints hiện tại:

```json
{
  "commandId": "55555555-5555-4555-8555-555555555555",
  "expectedRevision": 6,
  "action": "set",
  "field": "constraints",
  "value": ["Dữ liệu công khai", "Thời gian thực hiện 3 tháng"]
}
```

Tối đa 100 item constraints. Mỗi chuỗi tối đa 8000 ký tự; tổng biểu diễn lệnh nội bộ, gồm tên action/field và ký tự JSON, cũng phải nằm trong 8000 ký tự. Vì vậy value đúng 8000 ký tự vẫn có thể nhận 422 ACTION_TOO_LARGE do phần bao quanh. Không có API ghi trực tiếp toàn bộ profile JSON hoặc tự sửa nguồn/status của một trường.

### 9.2. skip — để chi tiết đang hỏi sang bước sau

Áp dụng cho **câu hỏi đang chờ**, không truyền field. Giá trị được đánh dấu để sau; phản hồi chứa câu hỏi tiếp theo khi còn điểm cần hỏi.

```json
{
  "commandId": "66666666-6666-4666-8666-666666666666",
  "expectedRevision": 7,
  "action": "skip"
}
```

`domain`, `topic`, `research_problem` không được skip để chốt hồ sơ. Không có câu hỏi hoặc câu hỏi không được bỏ qua trả 409 QUESTION_NOT_SKIPPABLE. Có thể trả lời “chưa biết” qua `/turns` để nhận hỗ trợ thêm.

### 9.3. review — ghi nhận đã xem đúng version

Lấy `profile.version` vừa hiển thị, gửi cùng revision hiện tại:

```json
{
  "commandId": "77777777-7777-4777-8777-777777777777",
  "expectedRevision": 8,
  "action": "review",
  "profileVersion": 4
}
```

Trả 200, cập nhật `lastReviewedVersion`. Review không đồng nghĩa với confirm và không bảo đảm `can_confirm=true`. Version cũ trả 409 PROFILE_VERSION_CONFLICT. Khi có lượt LLM pending, review bị chặn; vẫn có thể GET để xem hồ sơ đã commit.

### 9.4. confirm — xác nhận hồ sơ

Gửi revision hiện tại và profile version đang hiển thị khi người dùng bấm xác nhận.

```json
{
  "commandId": "88888888-8888-4888-8888-888888888888",
  "expectedRevision": 9,
  "action": "confirm",
  "profileVersion": 4
}
```

Điều kiện chốt: domain/topic/research_problem có giá trị CONFIRMED và đủ rõ, không để sau/không áp dụng; target hoặc context được xác nhận; không còn issue mở; nguồn hợp lệ. Không bắt mọi trường tùy chọn đều có giá trị.

Phiên bản cũ trả 409 PROFILE_VERSION_CONFLICT. Hồ sơ chưa đủ điều kiện trả 400 INVALID_ACTION. Thành công trả profile với `clarificationStatus=CLARIFIED`, `workflowStatus=CONFIRMED`, `readiness.search_ready=true`. Việc đổi trạng thái có thể tạo snapshot mới; lấy version/ID từ response, không dùng lại số version trong request làm bản cuối.

CONFIRMED ghi nhận ý người dùng, không phải xác minh khoa học hoặc chứng minh research gap. Chỉ chuyển sang tìm tài liệu khi người dùng chọn chuyển bước và readiness phù hợp.

### 9.5. resolve — xử lý mâu thuẫn hoặc vấn đề phạm vi

GET phiên, hiển thị issue trong `profile.profileData.conflicts` hoặc `scope_issues`. Lấy nguyên `id` và `fingerprint` của issue vừa xem; các trường bị ảnh hưởng phải có giá trị CONFIRMED.

```json
{
  "commandId": "99999999-9999-4999-8999-999999999999",
  "expectedRevision": 10,
  "action": "resolve",
  "issueId": "abababab-abab-4bab-8bab-abababababab",
  "issueFingerprint": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "reason": "Tôi chọn giữ phạm vi sinh viên năm nhất như đã chỉnh trong hồ sơ."
}
```

Fingerprint trên chỉ minh họa định dạng **64 ký tự hex chữ thường**; phải dùng fingerprint thật từ response. Thiếu lý do/thuộc tính trả 422. Issue không còn khớp trả 409 ISSUE_CHANGED. Resolve issue đã RESOLVED bằng command ID mới trả 409 ISSUE_ALREADY_RESOLVED; gửi lại command thành công cũ vẫn được nhận diện là replay.

### 9.6. cancel — hủy lượt pending

```json
{
  "commandId": "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  "expectedRevision": 11,
  "action": "cancel"
}
```

Hủy pending/candidate, giữ snapshot đã commit và lịch sử phục vụ audit; không hoàn ngân sách đã dùng. Tin nhắn của lượt đã hủy không trở thành nguồn dữ kiện cho các lượt tiếp theo. Cancel không xóa phiên, không xóa lịch sử và không đảo ngược lượt đã commit.

Không có pending trả 409 NO_PENDING_TURN. Lượt đã hủy không thể retry; gửi nội dung tiếp theo bằng clientTurnId mới.

## 10. POST SESSION/retry — tiếp tục lượt lỗi

**Chức năng:** thử tiếp phase pending đã lưu, không thêm lại tin nhắn người dùng. Lấy ID từ `pendingTurn.clientTurnId`, revision từ response lỗi hoặc GET mới nhất.

```json
{
  "clientTurnId": "33333333-3333-4333-8333-333333333333",
  "expectedRevision": 12
}
```

Nếu pending đang COMPOSE, retry tiếp COMPOSE thay vì phân tích lại ANALYZE. Trả 200 và SessionView khi hoàn tất; lỗi tiếp vẫn giữ thông tin phục hồi. ID không khớp pending trả 409 NO_MATCHING_PENDING_TURN. Nếu lượt đó đã hoàn tất, API trả trạng thái hiện tại mà không gọi lại model.

Ví dụ lỗi timeout đã phân loại:

```json
{
  "errorCode": "LLM_TIMEOUT",
  "message": "LLM hết thời gian; dùng retry hoặc cancel.",
  "sessionId": "22222222-2222-4222-8222-222222222222",
  "revision": 12,
  "pendingTurn": {
    "clientTurnId": "33333333-3333-4333-8333-333333333333",
    "phase": "ANALYZE",
    "attemptsUsed": 1
  }
}
```

`attemptsUsed` là số bản ghi attempt hiện có của lượt, không phải số lần còn được phép thử. Không tự suy ra ngân sách retry từ thuộc tính này. Không lặp retry vô hạn ở Java/proxy.

## 11. GET lịch sử

### 11.1. GET SESSION/messages

**Chức năng:** lấy message theo sequence tăng dần, phục vụ dựng lại hội thoại. Lịch sử audit có thể chứa message của lượt đã hủy; không coi mọi message lịch sử là dữ kiện đang có hiệu lực.

| Query | Mặc định | Giới hạn |
|---|---|---|
| `afterSequence` | 0 | integer ≥ 0, chỉ lấy sequence lớn hơn cursor |
| `limit` | 100 | 1–100 |

```http
GET SESSION/messages?afterSequence=0&limit=50
```

Ví dụ response rút gọn:

```json
{
  "items": [
    {
      "id": "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
      "sequence": 1,
      "role": "USER",
      "kind": "CHAT",
      "text": "Tôi muốn nghiên cứu trợ lý AI.",
      "reply_to": null,
      "related_profile_id": null,
      "reply": null,
      "timestamp": "2026-10-21T08:00:00Z"
    }
  ],
  "nextAfterSequence": 1
}
```

`role` có thể là USER/ASSISTANT/SYSTEM. Message dùng snake_case ở các trường lõi như `reply_to`, `related_profile_id`. Gọi trang tiếp theo bằng `afterSequence=nextAfterSequence` cho đến khi items rỗng. Trang rỗng giữ nguyên cursor.

### 11.2. GET SESSION/profiles

**Chức năng:** lấy snapshot bất biến theo version tăng dần, phục vụ xem lịch sử hoặc đồng bộ PostgreSQL.

| Query | Mặc định | Giới hạn |
|---|---|---|
| `afterVersion` | 0 | integer ≥ 0, chỉ lấy version lớn hơn cursor |
| `limit` | 100 | 1–100 |

```http
GET SESSION/profiles?afterVersion=0&limit=50
```

Response có `items` là array ProfileView đầy đủ và `nextAfterVersion` là version cuối trang; nếu không có item thì giữ cursor đã gửi. Gọi tiếp đến khi items rỗng. Không coi số item bằng số lượt hội thoại: một lượt không đổi hồ sơ có thể không sinh version mới.

## 12. Profile và truy vấn tìm kiếm

| Thuộc tính ProfileView | Chức năng |
|---|---|
| `id`, `projectId`, `version` | Khóa snapshot, project và version để Java lưu idempotent |
| `clarificationStatus` | Trạng thái dành cho Java: DRAFT/IN_PROGRESS/CLARIFIED/NEEDS_REVIEW |
| `workflowStatus` | Trạng thái lõi: DRAFT/IN_PROGRESS/READY_FOR_REVIEW/CONFIRMED/NEEDS_REVIEW |
| `profileData.fields` | 11 field, mỗi giá trị có nội dung, trạng thái và nguồn |
| `profileData.search_keywords` | core_terms/synonyms/optional_terms; cần xem keyword_state/keyword_version |
| `profileData.conflicts`, `scope_issues` | Issue cần người dùng xử lý |
| `profileData.unresolved_questions` | Các điểm còn chưa xác định |
| `profileData.user_confirmed_assumptions` | Các giá trị MIXED đã xác nhận có nguồn người dùng trong projection |
| `profileData.keywords`, `topic` | Projection tương thích consumer tìm tài liệu hiện tại của SEApp |
| `createdBy`, `createdAt`, `updatedAt` | Metadata nguồn tạo và thời gian UTC |

Ví dụ một field trong `profileData.fields`:

```json
{
  "value": "Sinh viên năm nhất",
  "status": "CONFIRMED",
  "origin": "USER",
  "source_message_ids": ["dddddddd-dddd-4ddd-8ddd-dddddddddddd"],
  "source_quotes": ["Sinh viên năm nhất"],
  "deferred": false,
  "not_applicable": false,
  "clarification_needed": null
}
```

MISSING nghĩa là thiếu dữ kiện; INFERRED là AI suy luận; TENTATIVE là thông tin sơ bộ; CONFIRMED là đã được xác nhận theo quy tắc nguồn của hệ thống. `constraints` là array các giá trị cùng metadata này.

`initialSearchQuery` ưu tiên tối đa 5 keyword CURRENT gắn đúng version, fallback từ topic/target/context đã xác nhận. Không dùng keyword STALE hoặc field inferred/deferred làm dữ kiện query. Query chỉ có khi profile đủ điều kiện xác nhận, nhưng có thể xuất hiện trước confirm để preview. **Dùng `readiness.search_ready`, không chỉ kiểm tra query khác null, để quyết định đã hoàn thành bước làm rõ.**

Java map profile sang entity ProblemProfile, giữ UUID/version module cấp và lưu đúng profileData vào JSONB. Không đưa toàn bộ response phiên vào cột profile_data. Java kiểm tra quyền sở hữu project, giữ mapping project/session và đồng bộ snapshot idempotent theo UUID/version.

## 13. Mã lỗi và cách xử lý

| HTTP | errorCode thường gặp | Cách xử lý |
|---|---|---|
| 400 | SECRET_IN_INPUT, INVALID_ACTION | Sửa input; không đưa khóa vào dữ kiện; kiểm tra readiness/nguồn/điều kiện action |
| 401 | UNAUTHORIZED | Gửi đúng X-Service-Key |
| 404 | SESSION_NOT_FOUND | Kiểm tra sessionId, projectId và mapping đang lưu |
| 409 | REVISION_CONFLICT, PROFILE_VERSION_CONFLICT | GET và hiển thị hồ sơ hiện tại trước thao tác tiếp |
| 409 | SESSION_BUSY | Đợi request đang chạy hoàn tất rồi đọc lại |
| 409 | SESSION_ID_REUSED, TURN_ID_REUSED, COMMAND_ID_REUSED | Dùng ID ổn định cho cùng thao tác, ID mới cho thao tác khác; không thay payload của ID cũ |
| 409 | TURN_PENDING, NO_MATCHING_PENDING_TURN, NO_PENDING_TURN | Đồng bộ pending qua GET rồi chọn retry/cancel phù hợp |
| 409 | QUESTION_NOT_SKIPPABLE, ISSUE_CHANGED, ISSUE_ALREADY_RESOLVED | Đọc hồ sơ/issue hiện tại và điều chỉnh thao tác |
| 422 | VALIDATION_FAILED, ACTION_TOO_LARGE | Sửa UUID, kiểu dữ liệu, thuộc tính thừa hoặc giới hạn kích thước |
| 502 | LLM_ERROR, UPSTREAM_UNAVAILABLE | Đọc pending/revision; cân nhắc retry hoặc cancel |
| 503 | SERVICE_NOT_CONFIGURED, LLM_NOT_CONFIGURED | Kiểm tra cấu hình khóa nội bộ hoặc LLM gateway ở server |
| 503 | STORAGE_UNAVAILABLE, INVALID_SESSION_DATA | Kiểm tra volume/quyền truy cập/dữ liệu; giữ DB để phục hồi |
| 504 | LLM_TIMEOUT | Dùng revision và pendingTurn mới nhất để retry/cancel |

Các lỗi đã phân loại trả JSON gồm `errorCode`, `message`; có thể thêm `sessionId`, `revision`, `pendingTurn`. Lỗi validation có `details` chỉ vị trí/loại lỗi, không phản chiếu input. Lỗi chưa được phân loại hoặc lỗi proxy có thể không theo JSON này; client cần xử lý cả trường hợp không parse được body.

Request mới cần expectedRevision khớp. Replay một mutation thành công được nhận diện trước kiểm tra revision, nên ID/payload cũ có thể được gửi lại sau lỗi mạng. Trong lúc pending, chỉ action cancel được phép cập nhật; các GET được phép khi khóa phiên đã thả.

## 14. Ví dụ Python chạy trọn luồng offline

Ví dụ dưới dùng dữ liệu cố định để kiểm tra API; thao tác review/confirm tự động trong script **chỉ dành cho dữ liệu thử**. Ở sản phẩm, hiển thị hồ sơ và nhận lựa chọn thật của người dùng trước confirm.

Khởi động service AI với `CLARIFICATION_OFFLINE=true`. Trong terminal client, cấu hình `CLARIFICATION_SERVICE_KEY` cùng giá trị server. Script dùng `httpx` (đã có trong `ai/requirements.txt`).

```python
import os
from uuid import uuid4

import httpx

project_id, session_id = uuid4(), uuid4()
base = f"http://localhost:8000/api/v1/clarification/projects/{project_id}/sessions"
session_url = f"{base}/{session_id}"
idea = (
    "domain=education; topic=AI tutoring; "
    "research_problem=difficulty learning programming; target=first-year students"
)

with httpx.Client(
    headers={"X-Service-Key": os.environ["CLARIFICATION_SERVICE_KEY"]},
    timeout=150,
) as client:
    def post(url, body):
        response = client.post(url, json=body)
        response.raise_for_status()
        return response.json()

    state = post(base, {"sessionId": str(session_id), "originalIdea": idea})
    state = post(f"{session_url}/turns", {
        "clientTurnId": str(uuid4()),
        "expectedRevision": state["revision"],
        "text": idea,
    })
    print("Question:", state["reply"])
    print("Readiness:", state["readiness"])
    assert state["readiness"]["can_confirm"]

    for action in ("review", "confirm"):
        state = post(f"{session_url}/actions", {
            "commandId": str(uuid4()),
            "expectedRevision": state["revision"],
            "profileVersion": state["profile"]["version"],
            "action": action,
        })

    assert state["profile"]["clarificationStatus"] == "CLARIFIED"
    assert state["readiness"]["search_ready"]
    print("Initial query:", state["initialSearchQuery"])

    response = client.get(f"{session_url}/profiles", params={"afterVersion": 0, "limit": 100})
    response.raise_for_status()
    print("Profile versions:", [p["version"] for p in response.json()["items"]])
```

Với hội thoại thật, để `CLARIFICATION_OFFLINE=false`, cấu hình LLM gateway và gửi ngôn ngữ tự nhiên. Nếu `can_confirm=false`, tiếp tục hỏi đáp hoặc chỉnh sửa; không dùng assert/confirm tự động như script dữ liệu thử.

## 15. Các lưu ý khi tích hợp

- Backend lưu mapping project/session, mutation ID và revision mới nhất; API hiện không có endpoint liệt kê toàn bộ phiên hoặc xóa phiên.
- Chọn timeout HTTP dài hơn hai ngân sách phase cộng overhead; với mặc định 60 giây/phase có thể dùng 150 giây khi thử tích hợp.
- Lưu profile theo UUID/version, không ghi đè snapshot cũ và không giữ transaction JPA mở khi chờ LLM.
- Storage runtime hiện dùng SQLite trên volume local một host. Profile JSON export không chứa đủ state để tự dựng lại pending/attempts/transcript.
- [OpenAPI](http://localhost:8000/openapi.json) là contract chi tiết về schema. Clarification chạy trong cùng service AI tại cổng 8000, dùng chung môi trường dependency; base path và `X-Service-Key` vẫn tách biệt với các endpoint tìm kiếm/phân tích bài báo.
