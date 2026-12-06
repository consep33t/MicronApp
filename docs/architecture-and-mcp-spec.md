# Arsitektur Core Engine & Spesifikasi MCP (`micronApp`)

Dokumen ini adalah kontrak resmi antara **Desktop UI (Tauri + React)**, **Core Engine (`services/mcp-engine`)**, dan **Agen AI Eksternal (`agy`, Claude Code, Codex)**.

---

## 1. Arsitektur 3 Lapis & Single-Owner Serial Daemon

1. **UI / IDE Layer (`apps/desktop/src/`)**: React + TypeScript strict + Tailwind + Monaco Editor.
2. **Desktop Shell (`apps/desktop/src-tauri/`)**: Tauri v2 (Rust) — lifecycle sidecar, capabilities terbatas, discovery `engine.lock.json`.
3. **Core Engine & MCP Server (`services/mcp-engine/`)**: Python (FastMCP + PySerial + PlatformIO CLI wrapper + SQLite WAL + Local MQTT/WS).

### Mekanisme Anti-Port Busy & Konkurensi (Windows-Safe)
- **Single-Owner Serial Daemon**: Hanya 1 proses `services/mcp-engine` yang boleh membuka port serial fisik (`pyserial`).
- **Port Discovery & Lockfile**: Daemon memilih port default `8765` (fallback dinamis `8765–8799`), membuat token sesi 256-bit acak, dan menulisnya ke `%LOCALAPPDATA%\micronApp\engine.lock.json` (permission user-only):
  ```json
  {
    "pid": 14220,
    "parent_pid": 14198,
    "port": 8765,
    "mcp_url": "http://127.0.0.1:8765/mcp",
    "ws_url": "ws://127.0.0.1:8765/ws/events",
    "token": "<64-hex-session-token>",
    "started_at": "2026-12-06T01:30:00Z"
  }
  ```
- **Konflik GUI vs CLI `stdio` (Auto-Fix)**:
  - `python -m mcp_engine.stdio_server` bertindak sebagai **Thin Proxy**.
  - Saat dipanggil oleh agen AI, proxy memeriksa `engine.lock.json` + `GET /health`. Jika daemon GUI aktif, proxy meneruskan JSON-RPC via HTTP ke daemon aktif (0 konflik port COM!).
  - Hanya jika tidak ada daemon aktif barulah proxy men-spawn daemon headless dengan OS file lock eksklusif.
- **Parent PID Watchdog**: Daemon memantau PID parent Tauri (atau stdin EOF) tiap 2 detik. Jika parent crash/hilang, daemon otomatis menutup seluruh handle `pyserial` dan exit bersih (mencegah zombie process).
- **Normalisasi Port Windows & Auto-Release saat Flashing**:
  - Port `COM10+` dinormalisasi menjadi `\\.\COM10`.
  - Setiap port dilindungi **Per-Port Async Mutex**.
  - Saat `flash_firmware` dipanggil:
    1. Periksa identitas port — **tolak** jika teridentifikasi sebagai `diagnostic_bridge` (`PORT_LOCKED_BY_BRIDGE`).
    2. Kirim event WebSocket `PORT_PAUSED_FOR_FLASH`.
    3. De-assert DTR/RTS dan tutup handle `pyserial` dengan bersih.
    4. Tunggu settle driver USB-Serial Windows **300ms** (retry backoff maks 3x jika `PermissionError 13`).
    5. Jalankan `pio run -t upload` / `esptool` dengan `subprocess` (`shell=False`).
    6. Buka kembali handle `pyserial` (jika sebelumnya terbuka) dan kirim event `PORT_RESUMED`.

---

## 2. Keamanan Server Lokal (WAJIB)

- **Bind Lokal Ketat**: Server hanya bind ke `127.0.0.1` (dilarang `0.0.0.0`).
- **Autentikasi Sesi**: Seluruh endpoint HTTP (`/mcp`, `/api/*`) dan WebSocket (`/ws/events`) wajib menyertakan `Authorization: Bearer <token>` (kecuali `GET /health` yang hanya mengembalikan status minimal `{"status":"ok"}`).
- **Host & Origin Guard**: Tolak request dengan `Host` selain `127.0.0.1:<port>` / `localhost:<port>`, dan tolak WebSocket dari `Origin` selain Tauri (`tauri://localhost`, `http://tauri.localhost`) atau Vite dev server lokal.
- **Anti Command Injection & Path Traversal**:
  - Semua panggilan CLI (`pio`, `esptool`, `arduino-cli`) wajib menggunakan `shell=False` dan array argumen.
  - `project_path` divalidasi canonical path agar selalu berada di dalam root workspace yang disetujui user.
  - Parameter `env`, `lib_name`, `port` divalidasi dengan regex whitelist ketat.

---

## 3. Daftar MCP Resources (Data Pasif / Read-Only — 7 Resource)

| URI Resource | Deskripsi |
| :--- | :--- |
| `iot://ports` | Daftar port serial aktif, VID/PID, deteksi otomatis board, dan role (`target` / `diagnostic_bridge` / `unknown`). |
| `iot://project/status` | Status workspace aktif, path proyek, environment `platformio.ini`, dan daftar library terinstal. |
| `iot://serial/{port}/tail` | 100 baris terakhir dari ring-buffer Serial Monitor (UTF-8 `errors="replace"` + opsi metadata baudrate). |
| `iot://telemetry/power` | Data real-time tegangan (V), arus (mA), daya (mW), dan status sensor dari Diagnostic Bridge (atau `HARDWARE_NOT_CONNECTED`). |
| `iot://kb/boards/{board_id}` | Skema JSON pinout resmi tervalidasi dari `knowledge-base/boards/`. |
| `iot://kb/components/{component_id}` | Skema JSON sensor/modul tervalidasi dari `knowledge-base/components/`. |
| `iot://mqtt/messages/tail` | 100 pesan terakhir yang melewati broker MQTT lokal. |

---

## 4. Daftar MCP Tools (Aksi Eksekusi — 22 Tools)

### A. Workspace & File/Editor Control (MVP)
1. `get_workspace_info()` -> `{ workspace_root, active_project, environments: [...] }`
2. `create_project(name: str, board_id: str, framework: str = "arduino")` -> Inisialisasi proyek PlatformIO valid berdasarkan `knowledge-base/boards/`.
3. `list_files(project_path: str, glob: str = "**/*")` -> Daftar file aman di dalam sandbox proyek.
4. `read_file(project_path: str, rel_path: str, start_line: int | null, end_line: int | null)` -> Baca isi file kode/konfigurasi.
5. `write_file(project_path: str, rel_path: str, content: str)` -> Tulis/buat file + memicu event `FILE_CHANGED` ke Monaco Editor.
6. `patch_file(project_path: str, rel_path: str, target: str, replacement: str)` -> Edit presisi (surgical edit) + memicu event `FILE_CHANGED`.
7. `open_file_in_ui(project_path: str, rel_path: str, line: int | null)` -> Mengarahkan fokus Monaco Editor di UI ke baris tertentu.

### B. Device, Build & Flashing (MVP)
8. `list_connected_devices()` -> Array `{ port, description, vid, pid, detected_board, role, is_open, baudrate }`.
9. `compile_firmware(project_path: str, env: str)` -> Menjalankan `pio run -d <project_path> -e <env>` (`shell=False`).
   - Output: `{ success: bool, exit_code: int, errors: [...], warnings: [...], flash_usage_pct: float | null, ram_usage_pct: float | null, raw_log: str }`.
10. `flash_firmware(project_path: str, env: str, port: str, allow_bridge_update: bool = false)` -> Memicu *Bridge Flash-Lock Check* + *Auto-Release* -> upload -> *Auto-Resume*.
    - Output: `{ success: bool, exit_code: int, status: "OK" | "PORT_LOCKED_BY_BRIDGE" | "FLASH_FAILED", raw_log: str }`.

### C. Serial Monitor & Hardware Control (MVP)
11. `open_serial_port(port: str, baudrate: int = 115200)` -> Membuka port di Serial Multiplexer.
12. `read_serial_log(port: str, lines: int = 50, timeout_ms: int = 2000, encoding: "utf8" | "hex" = "utf8")` -> Output `{ status: "OK" | "PORT_CLOSED", lines: [{ ts, data }] }`.
13. `send_serial_command(port: str, payload: str, append_newline: bool = true)` -> Output `{ sent: bool, bytes_written: int }`.
14. `reset_board(port: str, mode: "normal" | "bootloader" = "normal")` -> Mengatur urutan pulsa DTR/RTS untuk reset normal atau masuk bootloader.

### D. Manajemen Library Otomatis & Custom (MVP)
15. `search_library(query: str, framework: str = "arduino")` -> Membungkus `pio pkg search "<query>" --json-output` dengan SQLite cache fallback.
16. `install_library(project_path: str, library_name: str, version: str | null)` -> Memperbarui `platformio.ini` dan menjalankan `pio pkg install`.
17. `scaffold_custom_library(project_path: str, lib_name: str, header_code: str, source_code: str)` -> Membuat struktur standar `lib/<lib_name>/` lengkap dengan `library.json`, `.h`, dan `.cpp`.

### E. Elektrikal, Rekomendasi Pinout & Diagnostik (Fase Lanjut)
18. `recommend_components_and_pins(board_id: str, requirements: list)` -> Membaca `knowledge-base/` untuk merekomendasikan komponen kompatibel dan alokasi pin bebas konflik.
19. `validate_wiring_plan(board_id: str, connections: list, wifi_enabled: bool = true)` -> Validasi level logika (3.3V vs 5V), strapping pins, input-only, ADC2+WiFi, current budget total, konflik I2C, beban induktif, & common GND.
    - Output: `{ valid: bool, hazards: [...], warnings: [...], total_estimated_ma: float, recommended_alternatives: [...] }`.
20. `read_electrical_telemetry(bridge_port: str)` -> Membaca paket NDJSON v1.1 dari Diagnostic Bridge.
    - Output: `{ status: "OK" | "HARDWARE_NOT_CONNECTED" | "SENSOR_DISCONNECTED", bus_voltage_v: float | null, shunt_mv: float | null, current_ma: float | null, power_mw: float | null, gpio: {...}, i2c_scan: [...] }`.
21. `diagnose_circuit(project_path: str, target_port: str, bridge_port: str | null)` -> Menjalankan Rule Engine deterministik (Log Serial + Telemetri + Wiring Plan + `error-patterns.json`).

### F. IoT Backend, MQTT, WebSocket & Database Schema (Fase Lanjut)
22. `configure_local_iot_stack(mqtt_port: int = 1883, ws_port: int = 9001, broker_mode: "embedded" | "mosquitto" = "embedded", enable_sqlite_cache: bool = true)` + helper tools `mqtt_publish`, `mqtt_read_messages`, dan `generate_iot_db_schema(entities: list, target_db: "sqlite" | "postgresql_timescale")`.
