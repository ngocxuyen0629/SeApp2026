# SEApp — Research Discovery Platform

Nền tảng hỗ trợ khám phá nghiên cứu: từ một vấn đề nghiên cứu, hệ thống tìm bài báo, trích xuất bằng chứng, xây dựng ma trận so sánh, phát hiện khoảng trống (research gap) và đề xuất hướng nghiên cứu.

> Trạng thái: **giai đoạn khởi tạo** (v0.1.0). Đã có khung dự án, schema CSDL và cấu hình bảo mật; các tính năng chính chưa được cài đặt.

## Kiến trúc

| Thành phần | Công nghệ | Thư mục | Ghi chú |
|---|---|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4 | `frontend/` | Hiện mới có khung và dữ liệu mock |
| Backend | Java 21, Spring Boot 3.3, JPA, Spring Security (JWT), Flyway | `backend/` | REST API, cổng 8080 |
| AI service | FastAPI (Python) | `ai/` | Tích hợp nguồn học thuật (OpenAlex, Semantic Scholar) + xử lý LLM ở các module sau |
| CSDL | PostgreSQL 16 + pgvector | — | Chạy qua Docker Compose |

Nguồn dữ liệu học thuật: [OpenAlex](https://openalex.org) (tuỳ chọn Semantic Scholar).

## Mô hình dữ liệu

Schema được quản lý bằng Flyway (`backend/src/main/resources/db/migration/V1__init_schema.sql`), gồm các bảng chính:
`users`, `research_project`, `problem_profile`, `paper`, `project_paper`, `paper_analysis`, `evidence`, `research_gap`, `gap_evidence`, `research_direction`, `agent_run`, `agent_step_log`.

## Yêu cầu

- Docker và Docker Compose
- Để chạy riêng lẻ: JDK 21, Maven, Node.js (kèm npm)

## Bắt đầu nhanh

```bash
cp .env.example .env      # rồi chỉnh POSTGRES_PASSWORD, JWT_SECRET, ANTHROPIC_API_KEY...
docker compose up --build
```

Sau khi chạy:

- Frontend: http://localhost:5173
- Backend: http://localhost:8080 (health: `/actuator/health`)
- AI service: http://localhost:8000

> Backend gọi AI service qua `AI_SERVICE_URL` (mặc định `http://localhost:8000`). AI service sở hữu việc gọi OpenAlex/Semantic Scholar; backend vẫn chịu trách nhiệm persist, auth và orchestration.

## Chạy trong môi trường phát triển

```bash
# CSDL
docker compose up -d postgres

# AI service (port 8000)
cd ai
pip install -r requirements.txt
python -m uvicorn app.main:app --reload

# Backend (port 8080)
cd backend
mvn spring-boot:run

# Frontend
cd frontend
npm install
npm run dev
```

Các lệnh khác của frontend: `npm run build`, `npm run typecheck`, `npm run preview`.
Kiểm thử backend: `mvn test` (trong `backend/`).

## Cấu hình

Toàn bộ biến môi trường được mô tả trong [`.env.example`](.env.example):

- **PostgreSQL**: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_PORT`
- **Backend**: `BACKEND_PORT`, `JWT_SECRET` (≥ 32 ký tự), `JWT_EXPIRATION_MINUTES`, `AI_SERVICE_URL`
- **Workflow**: `WORKFLOW_MAX_ITERATIONS`, `WORKFLOW_MAX_SEARCHES_PER_GAP`
- **Nguồn học thuật**: `OPENALEX_BASE_URL`, `OPENALEX_MAILTO`, `SEMANTIC_SCHOLAR_API_KEY`
- **AI service**: `LLM_PROVIDER`, `ANTHROPIC_API_KEY`, `LLM_MODEL`, `LLM_MAX_TOKENS`
- **Frontend**: `FRONTEND_PORT`, `VITE_API_BASE_URL`

Khoá API của LLM chỉ nằm phía server (AI service), không đưa vào frontend. **Không commit file `.env`.**

## Cấu trúc thư mục

```
SEApp/
├── backend/            # Spring Boot (com.seapp: common, config, security, ...)
├── frontend/           # React + Vite (features/, components/, api/, types/)
├── docker-compose.yml
└── .env.example
```
