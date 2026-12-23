# Scholia — Research Discovery Platform

Nền tảng hỗ trợ khám phá nghiên cứu: từ một vấn đề nghiên cứu, hệ thống tìm bài báo, trích xuất bằng chứng, xây dựng ma trận so sánh, phát hiện khoảng trống (research gap) và đề xuất hướng nghiên cứu.

> Trạng thái: **đang phát triển**. Đã nối xuyên suốt frontend → backend → AI cho: xác thực, dự án, tìm/phân tích bài báo, làm rõ ý tưởng (M2), sinh khoảng trống nghiên cứu (M5), duyệt gap và chọn hướng. Chưa có: kiểm chứng gap bằng tìm phản biện, chấm điểm hướng nghiên cứu, Research Map, upload PDF và xuất báo cáo.

## Mục lục

- [Kiến trúc](#kiến-trúc)
- [Tech stack và phiên bản](#tech-stack-và-phiên-bản)
- [Mô hình dữ liệu](#mô-hình-dữ-liệu)
- [Yêu cầu](#yêu-cầu)
- [Bắt đầu nhanh](#bắt-đầu-nhanh)
- [Chạy trong môi trường phát triển](#chạy-trong-môi-trường-phát-triển)
- [Cấu hình](#cấu-hình)
- [Cấu trúc thư mục](#cấu-trúc-thư-mục)
- [Quy ước Git và commit](#quy-ước-git-và-commit)
- [Lộ trình](#lộ-trình)

## Kiến trúc

```
┌──────────────┐  REST/JSON   ┌──────────────┐   HTTP    ┌──────────────┐
│  Frontend    │ ───────────▶ │   Backend    │ ────────▶ │  AI service  │
│  React + Vite│   (JWT)      │  Spring Boot │           │   FastAPI    │
└──────────────┘              └──────┬───────┘           └──────┬───────┘
                                     │ JPA / Flyway             │ LLM API
                              ┌──────▼───────┐           ┌──────▼───────┐
                               │ PostgreSQL 16│           │  9Router     │
                              │  + pgvector  │           └──────────────┘
                              └──────────────┘
```

| Thành phần | Thư mục | Cổng | Ghi chú |
|---|---|---|---|
| Frontend | `frontend/` | 5173 | Hiện mới có khung và dữ liệu mock |
| Backend | `backend/` | 8080 | REST API, xác thực JWT, health tại `/actuator/health` |
| AI service | `ai/app/` | 8000 | Tìm bài báo, phân tích bằng LLM và module làm rõ ý tưởng (M2) |
| CSDL | — | 5432 | Chạy qua Docker Compose |

Nguồn dữ liệu học thuật: [OpenAlex](https://openalex.org) (tuỳ chọn Semantic Scholar).

## Tech stack và phiên bản

### Frontend (`frontend/package.json`)

| Công nghệ | Phiên bản | Vai trò |
|---|---|---|
| React / React DOM | ^19.3.0 | UI |
| TypeScript | ^7.0.2 | Ngôn ngữ, kiểm tra kiểu |
| Vite | ^8.3.4 | Dev server và bundler |
| @vitejs/plugin-react | ^6.1.2 | Plugin React cho Vite |
| Tailwind CSS + @tailwindcss/vite | ^4.3.3 | Styling |
| React Router DOM | ^7.18.4 | Định tuyến |
| lucide-react | ^1.56.0 | Bộ icon |
| clsx | ^2.1.1 | Ghép class có điều kiện |
| Node.js | 22 LTS trở lên (phát triển trên 24.11) | Runtime cho build |

Phiên bản chính xác được khoá trong `frontend/package-lock.json`.

### Backend (`backend/pom.xml`)

| Công nghệ | Phiên bản | Vai trò |
|---|---|---|
| Java (Temurin) | 21 | Runtime / ngôn ngữ |
| Spring Boot | 4.1.1 | Framework (web, data-jpa, security, validation, actuator, flyway) |
| Hibernate / Spring Security | theo BOM của Spring Boot 4.1.1 | ORM / bảo mật |
| Flyway (`flyway-core`, `flyway-database-postgresql`) | theo BOM | Migration CSDL |
| PostgreSQL JDBC driver | theo BOM | Kết nối CSDL |
| jjwt (`api`, `impl`, `jackson`) | 0.12.6 | Phát hành và xác thực JWT |
| springdoc-openapi-starter-webmvc-ui | 3.1.1 | Swagger UI / OpenAPI (`/swagger-ui.html`) |
| Lombok | 1.18.44 | Giảm boilerplate |
| H2 (test) | theo BOM | CSDL cho kiểm thử |
| Maven | 3.9 | Build (image `maven:3.9-eclipse-temurin-21`) |

### Hạ tầng và AI

| Công nghệ | Phiên bản | Ghi chú |
|---|---|---|
| PostgreSQL + pgvector | 16 (`pgvector/pgvector:pg16`) | Lưu dữ liệu và vector embedding |
| Docker Compose | v2 | Điều phối các service |
| AI service | FastAPI (Python), xem `ai/requirements.txt` | Tìm bài (OpenAlex / Semantic Scholar), chuẩn hoá metadata, phân tích bài báo bằng LLM và làm rõ ý tưởng (M2 + SQLite) |
| LLM | 9Router, OpenAI-compatible | Gateway chung qua `LLM_BASE_URL` và `LLM_API_KEY`; model riêng theo workflow |

## Mô hình dữ liệu

Schema được quản lý bằng Flyway (`backend/src/main/resources/db/migration/V1__init_schema.sql`), gồm các bảng:

| Nhóm | Bảng |
|---|---|
| Người dùng và dự án | `users`, `research_project`, `problem_profile` |
| Bài báo | `paper`, `project_paper`, `paper_analysis` |
| Bằng chứng và khoảng trống | `evidence`, `research_gap`, `gap_evidence` |
| Hướng nghiên cứu | `research_direction` |
| Theo dõi agent | `agent_run`, `agent_step_log` |

Không sửa file migration đã áp dụng; mọi thay đổi schema thêm bằng file mới (`V2__...sql`, `V3__...sql`).

## Yêu cầu

- Chạy bằng Docker: Docker và Docker Compose v2
- Chạy riêng lẻ: JDK 21, Maven 3.9+, Node.js 22+ (kèm npm)

## Bắt đầu nhanh

```bash
cp .env.example .env      # rồi chỉnh POSTGRES_PASSWORD, JWT_SECRET, LLM_BASE_URL, LLM_API_KEY...
docker compose up --build
```

Sau khi chạy:

- Frontend: http://localhost:5173
- Backend: http://localhost:8080 (health: `/actuator/health`)
- AI service: `http://ai:8000` trên mạng nội bộ của Compose

Compose tự chạy Scholar Gateway trên mạng nội bộ. Luồng tìm bài tự động qua Semantic Scholar dùng một hàng chờ (cách nhau tối thiểu 1,1 giây); OpenAlex là nguồn dự phòng. Gateway dùng chung `CLARIFICATION_SERVICE_KEY` với AI service và không cần Redis.

Nếu LLM gateway chạy trên máy host, đặt `DOCKER_LLM_BASE_URL` trong `.env` thành URL dùng `host.docker.internal` thay cho `localhost`. Khi đổi `BACKEND_PORT`, cập nhật `VITE_API_BASE_URL` theo cùng cổng rồi build lại frontend.

Clarification (M2) chạy trong cùng service AI ở cổng 8000, dùng `X-Service-Key` nội bộ và cùng LLM gateway với các module AI khác. Điền `CLARIFICATION_SERVICE_KEY` cùng các biến `LLM_*` trong `.env` root. Muốn mở Swagger ở <http://localhost:8000/docs>, chạy AI riêng theo mục phát triển bên dưới. Xem [hướng dẫn API](ai/docs/clarification-api.md) và [chạy local](ai/docs/clarification.md). Backend gọi cùng `AI_SERVICE_URL` (`http://ai:8000` trong Compose) qua `/api/projects/{id}/clarification/*` sau khi kiểm tra quyền project. Khóa nội bộ chỉ lưu ở server, không gửi xuống frontend. Volume `clarification-data` giữ phiên sau restart; `/health/clarification` chỉ xác nhận HTTP còn hoạt động.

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

| Lệnh | Thư mục | Mục đích |
|---|---|---|
| `npm run dev` | `frontend/` | Dev server |
| `npm run build` | `frontend/` | Kiểm tra kiểu và build production |
| `npm run typecheck` | `frontend/` | Chỉ kiểm tra kiểu |
| `npm run preview` | `frontend/` | Xem bản build |
| `mvn test` | `backend/` | Chạy kiểm thử (dùng H2) |
| `mvn -DskipTests package` | `backend/` | Đóng gói JAR |

## Kiểm thử

Backend dùng **H2 in-memory** nên `mvn test` chạy được không cần PostgreSQL. Cấu hình test (H2, tắt Flyway, không gọi mạng) nằm trong `systemPropertyVariables` của surefire ở `backend/pom.xml`, nên `application.properties` là file cấu hình duy nhất:

```bash
cd backend && mvn test     # 124 test
```

H2 không bắt được lỗi riêng của PostgreSQL (kiểu enum, jsonb). Vì vậy có thêm bài kiểm tra chạy thật trên PostgreSQL, xem [Kiểm thử tích hợp](#kiểm-thử-tích-hợp).

Cấu trúc test đặt cạnh code, đúng package của `main`:

```
backend/src/test/java/com/seapp/
├── controller/PaperControllerTest.java        # E2E qua chuỗi filter JWT thật
├── security/JwtUtilsTest.java                  # ký / xác thực / hết hạn token
└── service/
    ├── LiteratureSearchServiceTest.java         # luồng tìm tài liệu + chống truy cập chéo dự án
    ├── PaperMapperTest.java                     # ánh xạ citation count, evidence level
    └── PaperServiceTest.java                   # thêm / gắn / sửa / gỡ bài báo trong dự án
```

AI service dùng `pytest`:

```bash
cd ai && python -m pytest     # 13 test (contract OpenAPI, clarification, analysis, scholar)
```

Frontend dùng `vitest`:

```bash
cd frontend && npm test       # unit test của mapper và nhận diện ý định
```

### Kiểm thử tích hợp

Luồng đầy đủ (dự án → làm rõ → bài báo → phân tích → gap → duyệt → chọn hướng) đã được chạy trên PostgreSQL thật qua backend và frontend data layer:

```bash
docker run -d --name seapp-it-pg -e POSTGRES_DB=seapp_it -e POSTGRES_USER=seapp -e POSTGRES_PASSWORD=seapp_it_pw -p 55432:5432 pgvector/pgvector:pg16
# chạy AI service (CLARIFICATION_OFFLINE=true, CLARIFICATION_SERVICE_KEY=...) và backend trỏ tới DB trên, rồi:
cd frontend
SEAPP_API=http://localhost:8081/api npx vitest run tests/api.integration.test.ts
SEAPP_STUB_ENGINE=1 SEAPP_API=http://localhost:8081/api npx vitest run tests/api.integration.test.ts   # khi M4/M5 được thay bằng stub
```

Các bước dùng LLM (phân tích bài báo, sinh gap) cần `ANTHROPIC_API_KEY`; không có khóa thì backend trả 502/503 có mã lỗi rõ ràng thay vì tạo kết quả giả.

## Xem thử giao diện với dữ liệu mẫu

Không cần backend, AI service hay đăng nhập: mở `http://localhost:5173/demo` (hoặc thêm `?demo=1` vào bất kỳ địa chỉ nào). Giao diện chạy trên dữ liệu bịa sẵn trong bộ nhớ (5 dự án ở các bước khác nhau, một dự án đầy đủ bài báo, ma trận, gap, hướng nghiên cứu), thao tác chọn, đánh dấu, sửa hồ sơ đều hoạt động cho tới khi tải lại trang và không lưu ở đâu cả. Nút **Exit** cạnh logo (hoặc `?demo=0`) quay về dữ liệu thật. Câu trả lời của trợ lý trong chế độ này là câu có sẵn, ghi rõ "Sample mode".

## Cấu hình

Toàn bộ biến môi trường được mô tả trong [`.env.example`](.env.example) (chạy local) và [`deploy/env.prod.example`](deploy/env.prod.example) (deploy lên VM). Docker Compose, backend và AI service cùng đọc một file `.env` ở thư mục gốc. Các biến ghi `REQUIRED` phải điền; dòng bắt đầu bằng `#` là tuỳ chọn, để nguyên thì dùng mặc định.

- **Bắt buộc**: `POSTGRES_PASSWORD`, `JWT_SECRET` (≥ 32 ký tự), `LLM_BASE_URL`, `LLM_API_KEY`, `CLARIFICATION_SERVICE_KEY`
- **PostgreSQL**: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PORT`; tuỳ chọn `SPRING_DATASOURCE_URL` (DB bên ngoài), `SPRING_FLYWAY_BASELINE_*`
- **Backend**: `BACKEND_PORT`, `JWT_EXPIRATION_MINUTES`, `REFRESH_TOKEN_EXPIRATION_DAYS`, `SEED_USERS` (tạo tài khoản test; đặt `false` trên server dùng chung), `CORS_ALLOWED_ORIGINS`, `AI_SERVICE_URL`, `AI_SERVICE_TIMEOUT_SECONDS`, `AI_GAP_TIMEOUT_SECONDS`, `AI_ANALYSIS_TIMEOUT_SECONDS`
- **Workflow**: `WORKFLOW_MAX_ITERATIONS`, `WORKFLOW_MAX_SEARCHES_PER_GAP`
- **Nguồn học thuật**: `OPENALEX_BASE_URL`, `OPENALEX_API_KEY`, `SEMANTIC_SCHOLAR_BASE_URL`, `SEMANTIC_SCHOLAR_API_KEY` (nên có, thiếu key thì tìm bài báo hay lỗi 429)
- **AI service**: M4 Analyze dùng `cx/gpt-6.2-sol` (`M4_LLM_MODEL`) để phân tích từng paper trong một lượt và chọn trích dẫn theo đoạn nguồn. M4 Key findings dùng `cx/gpt-6.1-terra` (`M4_KEY_FINDINGS_LLM_MODEL`) để viết bản đầu. Nếu một paper có bằng chứng dùng được nhưng chưa được dẫn, validator trả lỗi về đúng node viết để bổ sung một lần, giữ prompt/nguồn gốc cho cache và giữ nguyên bản nháp hợp lệ. Biến `M4_KEY_FINDINGS_SUPPLEMENT_LLM_MODEL` được giữ để tương thích cấu hình cũ. M2, M3, M5 và M6 mặc định dùng `cx/gpt-6.1-terra`. M3 chỉ gọi thêm `cx/gpt-6.2-sol` để tìm bài gốc cho benchmark chưa xác định được từ các nguồn đã tìm. Đặt biến model của workflow thành rỗng để dùng `LLM_MODEL`. Các giới hạn chung dùng `LLM_MAX_TOKENS` và `LLM_TIMEOUT_SECONDS`; xem `.env.example` cho `DOCKER_LLM_BASE_URL`, `M5_*`, `CLOUDFLARE_*`, `FULLTEXT_CACHE_*` và `LANGSMITH_*`.
- **Đọc bảng PDF cho M4 (tuỳ chọn)**: tại **Compare**, bật **Read PDF tables for benchmark comparison** rồi bấm Compare để đọc lại các paper đã chọn. Luồng mặc định dùng PyMuPDF. Chế độ bảng bổ sung tối đa bốn trang ứng viên bằng PyMuPDF4LLM (CPU, không OCR); nếu không tìm được bảng hoặc hết giờ thì tiếp tục với văn bản gốc. Key findings của chế độ này yêu cầu trích dẫn từ trang PDF gốc. Chế độ Docling thử nghiệm qua `PDF_DOCLING_MODELS_PATH` vẫn cần cài thêm `ai/requirements-docling.txt` và mount các model đã tải sẵn.
- **Clarification**: `M2_LLM_MODEL`, `CLARIFICATION_DATA_DIR`, `CLARIFICATION_OFFLINE`, `CLARIFICATION_TIMEOUT_SECONDS`, `CLARIFICATION_COMPOSE_QUESTIONS`, `CLARIFICATION_WEB_SEARCH_ENABLED`, `TAVILY_API_KEY`. Chạy trong service AI; Compose cố định data dir `/var/lib/clarification` cho volume, chạy local dùng `CLARIFICATION_DATA_DIR` trong `.env` root hoặc `ai/.env`.
- **Frontend**: `FRONTEND_PORT`, `VITE_API_BASE_URL` (gắn vào lúc build, đổi xong phải build lại frontend)

Khoá API của LLM chỉ nằm phía server (AI service), không đưa vào frontend. **Không commit file `.env`.**

## Cấu trúc thư mục

```
SEApp/
├── backend/                     # Spring Boot (package com.seapp)
│   ├── src/main/java/com/seapp/
│   │   ├── common/              # ApiException, Enums, GlobalExceptionHandler
│   │   ├── config/              # SecurityConfig, SeAppProperties
│   │   └── security/            # JwtService, JwtAuthFilter, CurrentUser
│   ├── src/main/resources/
│   │   ├── application.properties
│   │   └── db/migration/        # Flyway migrations
│   ├── src/test/
│   └── Dockerfile
├── frontend/                    # React + Vite
│   └── src/
│       ├── api/                 # Gọi API, dữ liệu mock
│       ├── components/          # common, layout, evidence, gaps, journey, matrix
│       ├── features/            # auth, clarification, directions, gaps, map, matrix, papers, projects
│       ├── styles/
│       └── types/
├── ai/                          # Service AI (một FastAPI)
│   ├── app/                     # main, openalex, semanticscholar, analysis, fulltext, config
│   │   └── clarification/       # M2: router, workflow, prompt và session store SQLite
│   ├── docs/                    # Hướng dẫn clarification
│   └── tests/
├── docs/                        # Tài liệu
├── docker-compose.yml
└── .env.example
```

## Quy ước Git và commit

### Nhánh

| Nhánh | Mục đích |
|---|---|
| `main` | Ổn định, mỗi lần merge là một mốc phát hành |
| `develop` | Nhánh tích hợp, nhận code từ các nhánh tính năng |
| `feature/<scope>-<mô-tả>` | Tính năng mới, tách từ `develop` |
| `fix/<scope>-<mô-tả>` | Sửa lỗi |
| `hotfix/<mô-tả>` | Sửa khẩn trên `main`, sau đó merge ngược về `develop` |

Ví dụ: `feature/backend-auth-api`, `fix/frontend-matrix-scroll`.

### Định dạng commit

Dự án dùng [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <mô tả ngắn, thể mệnh lệnh, không chấm cuối>

[body: giải thích vì sao và thay đổi gì, tuỳ chọn]

[footer: BREAKING CHANGE, Closes #<issue>, tuỳ chọn]
```

**type**

| Type | Dùng khi |
|---|---|
| `feat` | Thêm tính năng |
| `fix` | Sửa lỗi |
| `docs` | Chỉ đổi tài liệu |
| `style` | Định dạng, không đổi logic |
| `refactor` | Tái cấu trúc, không đổi hành vi |
| `perf` | Cải thiện hiệu năng |
| `test` | Thêm hoặc sửa test |
| `build` | Build, dependency, Dockerfile |
| `ci` | Cấu hình CI |
| `chore` | Việc vặt khác (không đụng code chạy) |
| `revert` | Hoàn tác commit trước |

**scope** (tuỳ chọn): `backend`, `frontend`, `ai`, `db`, `docker`, `docs`, hoặc tên module như `auth`, `papers`, `gaps`, `matrix`.

**Ví dụ**

```
feat(auth): add login and register endpoints
fix(matrix): correct column order when sorting by year
feat(db): add V2 migration for paper embeddings
build(frontend): bump vite to 8.3.4
docs: add commit convention to README
refactor(security)!: move JWT parsing out of filter

BREAKING CHANGE: JwtService.parse now throws ApiException
```

**Quy tắc**

- Mỗi commit làm một việc, build và test vẫn qua.
- Dòng tiêu đề tối đa khoảng 72 ký tự.
- Không commit `.env`, khoá API, `node_modules/`, `target/`, `dist/`.
- Thay đổi schema luôn đi kèm file migration Flyway mới.

### Pull request

1. Tách nhánh từ `develop`, commit theo quy ước trên.
2. Chạy `mvn test` (nếu đổi backend) và `npm run build` (nếu đổi frontend) trước khi mở PR.
3. Mở PR vào `develop`, mô tả rõ thay đổi và cách kiểm tra.
4. Cần ít nhất một người review; ưu tiên squash merge để lịch sử gọn.

## Lộ trình

- [x] Khung dự án, schema CSDL, cấu hình bảo mật JWT
- [x] API xác thực và quản lý dự án nghiên cứu
- [x] AI service (FastAPI) và tích hợp LLM
- [x] Tìm kiếm bài báo qua OpenAlex / Semantic Scholar
- [ ] Trích xuất bằng chứng và chuẩn hoá citation count
- [ ] Ma trận so sánh, phát hiện research gap, đề xuất hướng nghiên cứu
- [ ] Frontend kết nối API thật (thay dữ liệu mock)
- [x] Dockerfile cho AI service (gồm clarification)
- [ ] Dockerfile cho frontend
