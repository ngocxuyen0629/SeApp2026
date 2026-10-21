# Clarification API

Module M2 của SEApp: nhận ý tưởng nghiên cứu, hỏi đáp làm rõ và tạo Problem Profile có phiên bản. HTTP API hỗ trợ chỉnh sửa, review/xác nhận, lịch sử và phục hồi lượt đang chờ. Gemini phân tích hội thoại; SQLite lưu phiên và snapshot.

## Chạy local

Yêu cầu Python **3.12** và `uv`. Từ root repo:

```powershell
cd ai/clarification
uv sync --frozen --no-dev
# Nếu chưa có .env, tạo từ .env.example rồi điền khóa local.
uv run --no-dev python -m clarification --host 127.0.0.1 --port 8001
```

File `.env` mặc định được đọc từ thư mục làm việc; có thể truyền `--env-file <path>`. Biến môi trường ưu tiên hơn file. Không commit khóa thật.

- Swagger: <http://localhost:8001/docs>.
- Schema: <http://localhost:8001/openapi.json>.
- Health: <http://localhost:8001/health>.
- [Hướng dẫn API](docs/API.md): endpoint, payload, response, lỗi và luồng sử dụng.

## Cấu hình

| Biến | Chức năng |
|---|---|
| `CLARIFICATION_SERVICE_KEY` | Khóa nội bộ cho header `X-Service-Key`; giữ ở service và backend Java |
| `CLARIFICATION_DATA_DIR` | Thư mục lưu phiên, mặc định `data` |
| `CLARIFICATION_OFFLINE` | Mặc định `false`; `true` chỉ xử lý dữ liệu thử dạng `field=value`, không hiểu ngôn ngữ tự nhiên |
| `GEMINI_API_KEY` | Khóa Gemini cho hội thoại thật |
| `GEMINI_MODEL` | Model ID được tài khoản/gateway hỗ trợ |
| `GEMINI_TIMEOUT_SECONDS` | Ngân sách mỗi phase, mặc định 60 giây, gồm retry/backoff |
| `GEMINI_BASE_URL` | Gateway Gemini generateContent tùy chọn; để trống dùng endpoint mặc định |
| `GEMINI_COMPOSE_QUESTIONS` | Tùy chọn diễn đạt câu hỏi bằng model |

Thiếu service key, API nghiệp vụ trả 503. Thiếu Gemini key, thao tác cần model trả 503; đọc phiên và thao tác local vẫn dùng được. `/health` chỉ kiểm tra HTTP, không xác minh model/credential/storage.

## Lưu trữ và tích hợp

`CLARIFICATION_DATA_DIR/sessions/<UUID>/session.sqlite3` giữ hội thoại, snapshot, revision và pending turn. Dùng volume local bền vững trên một host; cơ chế SQLite/file lock hiện tại chưa dành cho nhiều host.

Backend Java kiểm tra quyền sở hữu project, giữ mapping project/session và gọi API bằng khóa nội bộ. Mỗi mutation dùng ID ổn định và revision hiện tại; retry/cancel phục hồi lượt đang chờ. Java có thể đồng bộ snapshot sang PostgreSQL theo UUID/version. Frontend gọi Java; service chưa được nối vào luồng Java/UI của repo.

Module dùng môi trường riêng vì dependency khác AI service tại `ai/app/`. Các endpoint được giữ dưới `/api/v1/clarification/projects/{project_id}/sessions`; service không thực hiện tìm bài báo.

## Docker

Từ thư mục module:

```powershell
docker build -t seapp-clarification .
docker run --rm -p 127.0.0.1:8001:8001 --env-file .env -e CLARIFICATION_DATA_DIR=/var/lib/clarification -v clarification-data:/var/lib/clarification seapp-clarification
```

Đặt lại data dir như trên để dữ liệu được ghi vào volume. Image chạy bằng user không phải root; build context chỉ gồm cấu hình package và source runtime.
