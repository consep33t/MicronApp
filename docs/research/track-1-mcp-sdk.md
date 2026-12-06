# Track 1 Research Report: MCP Python SDK & Streamable HTTP Auth

**Tanggal Verifikasi**: 2026-12-06  
**Role**: `micron-phase0-researcher`  
**Metode**: Verifikasi web sumber primer (`mcp` / `FastMCP` + Starlette/FastAPI ASGI specs)

---

## 1. Temuan Kunci Arsitektur Streamable HTTP

1. **Mounting `FastMCP` ke FastAPI/Starlette**:
   - `mcp = FastMCP("micronApp")` mengekspos ASGI app melalui `mcp.streamable_http_app()`.
   - Saat di-mount ke parent app (`app = FastAPI(lifespan=mcp_app.lifespan)` lalu `app.mount("/mcp", mcp_app)`), **binding `lifespan` WAJIB diteruskan** agar session manager Streamable HTTP terinisialisasi dengan benar.
2. **Larangan `BaseHTTPMiddleware` (Temuan Kritis!)**:
   - Menggunakan Starlette `BaseHTTPMiddleware` untuk autentikasi Bearer Token pada endpoint Streamable HTTP dapat memutus aliran chunked/SSE dan memicu `ClosedResourceError` atau deadlock.
   - **Solusi Terverifikasi**: Implementasikan autentikasi `Authorization: Bearer <token>` serta pemeriksaan header `Host` & `Origin` menggunakan **Pure/Raw ASGI Middleware** (`async def __call__(self, scope, receive, send)`).
3. **Interoperabilitas Agen (`agy`, Claude Code, Codex)**:
   - Koneksi via **Streamable HTTP** (`http://127.0.0.1:<port>/mcp`) memakai header `Authorization: Bearer <token>`.
   - Koneksi via **`stdio` Thin Proxy** (`python -m mcp_engine.stdio_server`) membaca `%LOCALAPPDATA%\micronApp\engine.lock.json` dan meneruskan JSON-RPC ke daemon HTTP aktif agar tidak pernah terjadi 2 proses berebut port COM.

## 2. Implikasi untuk Milestone 1 (`micron-mcp-backend`)
- Gunakan `RawLocalSecurityMiddleware` (pure ASGI) untuk membungkus `/mcp` dan `/ws/events`, sementara `/health` tetap terbuka lokal untuk healthcheck startup Tauri.
- Gunakan `uv` dengan Python 3.12 (`uv venv --python 3.12`) untuk mengelola `.venv` di `services/mcp-engine/`.
