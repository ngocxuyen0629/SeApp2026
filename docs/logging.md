# Log để trace: profile (M2) và tìm bài báo

Mọi dòng log dùng cặp `key=value` và một thẻ trong ngoặc vuông để `grep` nhanh. Log chỉ ghi id, số lượng, độ dài và loại lỗi; **không ghi nội dung người dùng gõ hay secret**.

| Thẻ | Nơi ghi | Ý nghĩa |
|---|---|---|
| `[profile]` | Backend `ClarificationService` | Mở phiên, gửi lượt (`turn`), thao tác (`action`), `retry`, lưu bản profile (`mirrored`), lỗi gọi AI |
| `[paper-search]` | Backend `LiteratureSearchService` và AI `api/papers.py` | Bắt đầu, xong (số kết quả, thời gian), thất bại (kèm nguyên nhân) |
| `[m2]` | AI `clarification/runtime.py`, `llm.py` | Lượt xử lý, từng lần gọi LLM, lỗi/timeout/output bị từ chối |

## Trace một yêu cầu
Dùng `project=<uuid>` (ở backend) hoặc `project=`/`session=` (ở AI, hai giá trị này bằng nhau với M2) làm khoá.

```bash
# Backend (terminal chạy mvnw) – thay <id> bằng project id
grep "<id>" backend.log | grep -E "\[(profile|paper-search)\]"
# AI
docker compose logs ai --no-log-prefix | grep -E "\[(m2|paper-search)\]" | grep "<id>"
```

## Đọc nhanh
- `[paper-search] failed ... error=...`: nguyên nhân thật của lỗi tìm bài (ví dụ `429 Too Many Requests` từ OpenAlex). Trước đây backend chỉ báo chung chung "source is unavailable".
- `[profile] AI service responded 502 message=LLM_ERROR`: lỗi nằm ở AI; xem tiếp `[m2] llm attempt failed ...` để biết do timeout, output sai schema hay thiếu tool call.
- `[m2] execute rejected ... code=TURN_PENDING`: lượt trước còn kẹt, cần retry hoặc cancel.

## Cấu hình
- Backend: `logging.level.com.seapp=INFO` (`application.properties`). Đổi sang `DEBUG` khi cần.
- AI: biến môi trường `LOG_LEVEL` (mặc định `INFO`), helper ở `ai/app/core/logging.py`.
