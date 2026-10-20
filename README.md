# SEApp — Research Discovery Platform

Nền tảng hỗ trợ khám phá nghiên cứu: từ một vấn đề nghiên cứu, hệ thống tìm bài báo, trích xuất bằng chứng, xây dựng ma trận so sánh, phát hiện khoảng trống (research gap) và đề xuất hướng nghiên cứu.

> Trạng thái: **giai đoạn khởi tạo** (v0.1.0). Đã có khung dự án, schema CSDL và cấu hình bảo mật; các tính năng chính chưa được cài đặt.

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
                              │ PostgreSQL 16│           │  Anthropic   │
                              │  + pgvector  │           └──────────────┘
                              └──────────────┘
```

| Thành phần | Thư mục | Cổng | Ghi chú |
|---|---|---|---|
| Frontend | `frontend/` | 5173 | Hiện mới có khung và dữ liệu mock |
| Backend | `backend/` | 8080 | REST API, xác thực JWT, health tại `/actuator/health` |
| AI service | `ai/` | 8000 | Được tham chiếu trong `docker-compose.yml` nhưng **chưa có nội dung** (thư mục rỗng) |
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
| AI service | FastAPI (Python), xem `ai/requirements.txt` | Tìm bài (OpenAlex / Semantic Scholar), chuẩn hoá metadata, phân tích bài báo bằng LLM |
| LLM | Cấu hình bằng `LLM_PROVIDER`, `LLM_MODEL` | Mặc định dùng Anthropic API |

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
cp .env.example .env      # rồi chỉnh POSTGRES_PASSWORD, JWT_SECRET, ANTHROPIC_API_KEY...
docker compose up --build
```

Sau khi chạy:

- Frontend: http://localhost:5173
- Backend: http://localhost:8080 (health: `/actuator/health`)
- AI service: http://localhost:8000

> Hiện tại `docker compose up` sẽ lỗi ở service `ai` (chưa có Dockerfile) và `frontend` (chưa có `frontend/Dockerfile`). Trong lúc đó hãy chạy `postgres` và `backend` bằng Docker, còn frontend chạy bằng `npm run dev`.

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

Backend dùng **H2 in-memory** (`backend/src/test/resources/application.yml`: `ddl-auto: create-drop`, Flyway tắt) nên `mvn test` chạy được không cần PostgreSQL:

```bash
cd backend && mvn test     # 192 test
```

Cấu trúc test đặt cạnh code, đúng package của `main`:

```
backend/src/test/java/com/seapp/
├── ContextLoadTest.java                          # app context load được trên H2
├── client/
│   ├── AiScholarClientTest.java                  # HTTP server thật: path, query, parse JSON
│   └── AiServiceClientTest.java                  # contract POST /api/v1/papers/analyze
├── config/
│   ├── DevUserSeederTest.java                    # seed tài khoản, bỏ qua tài khoản đã có
│   ├── OpenApiConfigTest.java                    # metadata OpenAPI + bearer scheme
│   └── SecurityConfigTest.java                   # bean filter chain, BCrypt, CORS
├── controller/
│   ├── AuthControllerTest.java                   # E2E đăng ký / đăng nhập / /me
│   ├── LiteratureSearchControllerTest.java       # E2E tìm tài liệu + chống truy cập chéo dự án
│   └── PaperControllerTest.java                  # E2E CRUD bài báo qua chuỗi filter JWT thật
├── dto/
│   ├── ApiResponseTest.java                      # envelope success / error
│   └── DtoMappingTest.java                       # ánh xạ entity -> DTO
├── entity/
│   ├── EntityDefaultsTest.java                   # giá trị mặc định của builder và @PrePersist
│   └── SchemaContractTest.java                   # mọi cột của entity phải có trong migration Flyway
├── enums/EnumValuesTest.java                     # khoá giá trị enum (đồng bộ với DB)
├── exception/GlobalExceptionHandlerTest.java     # status + error code của từng lỗi
├── repository/RepositoryQueryTest.java           # các truy vấn đặc biệt (maxVersion, sắp xếp, scope)
├── security/
│   ├── CustomUserDetailsServiceTest.java         # nạp user + map quyền
│   ├── JwtAuthenticationFilterTest.java           # filter đặt / không đặt SecurityContext
│   └── JwtUtilsTest.java                         # ký, xác thực, hết hạn token
└── service/
    ├── AuthServiceTest.java                      # đăng ký, đăng nhập, trùng email, tài khoản bị khoá
    ├── LiteratureSearchServiceTest.java          # luồng tìm tài liệu + chống truy cập chéo dự án
    ├── PaperAnalysisServiceTest.java             # trích xuất AI, bằng chứng, version, lỗi AI service
    ├── PaperMapperTest.java                      # citation count, evidence level
    ├── PaperServiceTest.java                     # thêm / gắn / sửa / gỡ bài báo trong dự án
    └── ProjectAccessServiceTest.java             # kiểm tra quyền sở hữu dự án
```

> `SchemaContractTest` đối chiếu `@Column` của entity với các file migration. Nếu entity khai báo
> một cột mà migration chưa tạo, production (`ddl-auto=validate`) sẽ **không start được** —
> nhưng khi dev chạy H2 thì lỗi này bị che. Test này bắt được trước khi deploy.

AI service dùng `pytest`:

```bash
cd ai && python -m pytest     # tests/test_scholar.py
```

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
├── backend/                     # Spring Boot (package com.seapp)
│   ├── src/main/java/com/seapp/
│   │   ├── common/              # ApiException, Enums, GlobalExceptionHandler
│   │   ├── config/              # SecurityConfig, SeAppProperties
│   │   └── security/            # JwtService, JwtAuthFilter, CurrentUser
│   ├── src/main/resources/
│   │   ├── application.yml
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
├── ai/                          # AI service (FastAPI): tìm bài, chuẩn hoá metadata, phân tích bài báo
│   ├── app/                     # main, openalex, semanticscholar, analysis, fulltext, config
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
- [ ] Dockerfile cho frontend và ai
