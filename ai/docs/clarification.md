# Clarification (M2)

Module M2 của SEApp: hỏi đáp làm rõ ý tưởng và tạo Problem Profile có phiên bản. Module chạy **trong cùng service AI** (`ai/app/clarification`) tại cổng **8000**, dùng LLM gateway OpenAI-compatible và lưu phiên bằng SQLite.

## Chạy local

Yêu cầu Python **3.12**. Từ root repo:

```powershell
cd ai
pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Điền `CLARIFICATION_SERVICE_KEY`, `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL` trong `.env` ở root repo (hoặc `ai/.env`). Biến môi trường ưu tiên hơn file; không commit khóa thật. `CLARIFICATION_OFFLINE=true` chỉ xử lý dữ liệu thử `field=value`.

- Swagger: <http://localhost:8000/docs>.
- Schema: <http://localhost:8000/openapi.json>.
- Health: <http://localhost:8000/health> và <http://localhost:8000/health/clarification>.
- Base path nghiệp vụ: `/api/v1/clarification/projects/{project_id}/sessions`.
- [Hướng dẫn API](clarification-api.md): cấu hình, endpoint, payload và xử lý lỗi.

## Lưu trữ và tích hợp

`CLARIFICATION_DATA_DIR` mặc định là `data`, lưu hội thoại và trạng thái phục hồi. Storage hiện phù hợp một host với volume local bền vững.

API yêu cầu `X-Service-Key`; backend Java cần kiểm tra quyền project trước khi gọi. Backend gọi cùng `AI_SERVICE_URL` (mặc định `http://localhost:8000`); client Java cho M2 chưa được nối vào repo.

## Docker

Từ root repo, điền các biến clarification/LLM trong `.env` root rồi chạy:

```powershell
docker compose up --build -d ai
```

Compose gắn volume `clarification-data` vào `/var/lib/clarification` để giữ phiên sau restart.
