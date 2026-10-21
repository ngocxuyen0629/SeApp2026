# Clarification API

Module M2 của SEApp: hỏi đáp làm rõ ý tưởng và tạo Problem Profile có phiên bản. API dùng Gemini và lưu phiên bằng SQLite.

## Chạy local

Yêu cầu Python **3.12** và `uv`. Từ root repo:

```powershell
cd ai/clarification
uv sync --frozen --no-dev
# Nếu chưa có .env, tạo từ .env.example rồi điền khóa local.
uv run --no-dev python -m clarification --host 127.0.0.1 --port 8001
```

Điền `CLARIFICATION_SERVICE_KEY`, `GEMINI_API_KEY` và `GEMINI_MODEL` trong `.env` của module theo [.env.example](.env.example). Biến môi trường ưu tiên hơn file; không commit khóa thật. `CLARIFICATION_OFFLINE=true` chỉ xử lý dữ liệu thử `field=value`.

- Swagger: <http://localhost:8001/docs>.
- Schema: <http://localhost:8001/openapi.json>.
- Health: <http://localhost:8001/health>.
- [Hướng dẫn API](docs/API.md): cấu hình, endpoint, payload và xử lý lỗi.

## Lưu trữ và tích hợp

`CLARIFICATION_DATA_DIR` mặc định là `data`, lưu hội thoại và trạng thái phục hồi. Storage hiện phù hợp một host với volume local bền vững.

API yêu cầu `X-Service-Key`; backend Java cần kiểm tra quyền project trước khi gọi. Module chạy riêng tại cổng 8001, chưa nối vào Java/UI của repo.

## Docker

Từ root repo, điền các biến clarification/Gemini trong `.env` root rồi chạy:

```powershell
docker compose --profile clarification up --build -d clarification
```

Compose gắn volume `clarification-data` vào `/var/lib/clarification` để giữ phiên sau restart.
