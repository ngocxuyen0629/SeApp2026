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

API yêu cầu `X-Service-Key`. Backend Java kiểm tra quyền project, gửi lượt chat đến AI qua `AI_SERVICE_URL` và đồng bộ trạng thái hồ sơ.

Khi đủ dữ kiện, người dùng có thể trả lời **Xác nhận** trong chat hoặc bấm **Confirm profile** trong Understand. Ứng dụng gửi revision hoặc phiên bản hồ sơ đang hiển thị để phát hiện thay đổi từ tab khác. Khi có xung đột, chat nêu phạm vi đang lưu, phương án thay thế nếu có, và cách trả lời để chọn. Các quyết định được lưu cùng lượt chat. Xác nhận hồ sơ mở bước tìm tài liệu để người dùng chủ động bắt đầu.

## Docker

Từ root repo, điền các biến clarification/LLM trong `.env` root rồi chạy:

```powershell
docker compose up --build -d ai
```

Compose gắn volume `clarification-data` vào `/var/lib/clarification` để giữ phiên sau restart.
