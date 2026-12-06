# Agile Milestone Plan — Event-Driven, No Calendar Deadlines (`micronApp`)

Pengembangan dibagi menjadi Milestone berurutan berbasis kualitas (*Definition of Done*). Setiap Milestone **hanya** boleh berpindah ke tahap berikutnya setelah **QA & HIL Verifier** (`micron-qa-hil-verifier`) menerbitkan laporan `APPROVED` di `docs/qa-reports/milestone-X.md`.

---

## Milestone 0: Pra-Pengembangan, Fondasi Repo & Pencarian Data (Fase 0)
- **Fokus**: Validasi toolchain Windows (`PlatformIO CLI`, `Python 3.11+`, `Rust`, `Node.js`), riset 4 track sesuai `docs/phase-0-research-playbook.md`, dan pengisian data primer `knowledge-base/`.
- **Role & Skill Aktif**: `micron-system-architect`, `micron-phase0-researcher`, `micron-qa-hil-verifier`.
- **Definition of Done (DoD)**:
  - Struktur monorepo, `AGENTS.md`, 6 custom skills (`.agents/skills/`), dan seluruh JSON Schema (`knowledge-base/schemas/`) aktif & valid.
  - Minimal 3 file JSON board (ESP32 DevKit V1, ESP32-S3, Arduino Uno) + 5 komponen/sensor + `usb-ids.json` + `error-patterns.json` terisi dengan `provenance` resmi dan lulus validasi schema.
  - Bukti eksekusi CLI nyata di Windows (`pio --version`, `pio pkg search --json-output`, deteksi port serial via `pyserial`) tersimpan di `docs/research/`.

## Milestone 1: Core MCP Engine & Serial Multiplexer (MVP Backend)
- **Fokus**: Membangun `services/mcp-engine/` (FastMCP Streamable HTTP + `stdio` Thin Proxy + Local Auth + Windows-safe Serial Multiplexer + CLI wrappers + Workspace/Library tools).
- **Role & Skill Aktif**: `micron-mcp-backend`, `micron-qa-hil-verifier`.
- **Definition of Done (DoD)**:
  - MCP Server dapat diakses oleh `agy`, Claude Code, atau Codex baik via HTTP maupun `stdio` Thin Proxy tanpa bentrok.
  - Siklus penuh lulus uji nyata pada minimal 1 board ESP32/Arduino: `list_connected_devices` -> `create_project` -> `compile_firmware` -> `flash_firmware` -> `read_serial_log`.
  - Fitur `search_library`, `install_library`, dan `scaffold_custom_library` lulus uji nyata.
  - Uji keamanan lokal (`QA-07`: Bearer token, Host/Origin guard, `shell=False`, path sandbox) lulus 100%.

## Milestone 2: Standalone Desktop IDE Shell (MVP Frontend)
- **Fokus**: Membangun `apps/desktop/` (Tauri v2 + React + TS strict + Monaco Editor + Sidecar lifecycle + Multiplexed WebSocket).
- **Role & Skill Aktif**: `micron-desktop-ui`, `micron-qa-hil-verifier`.
- **Definition of Done (DoD)**:
  - Aplikasi desktop membuka sidecar otomatis, menampilkan File Tree, Monaco Editor (auto-reload saat file diubah AI), dan Serial Monitor virtualized live via `/ws/events`.
  - **Uji Anti-Bentrok (`QA-01`)**: UI memantau Serial Monitor sementara AI Agent memicu `flash_firmware`; port otomatis `PORT_PAUSED_FOR_FLASH` -> upload sukses -> `PORT_RESUMED`.
  - Uji Anti-Zombie: saat proses Tauri dihentikan paksa, sidecar Python otomatis menutup port COM dan exit dalam <= 2 detik.

## Milestone 3: Electrical Telemetry, Diagnostic Bridge & Wiring Guardrail
- **Fokus**: Firmware Diagnostic Bridge (`firmware/diagnostic-bridge/`) dengan INA219/INA226 + NDJSON v1.1 + `identify` flash-lock + `recommend_components_and_pins` + `validate_wiring_plan` + `diagnose_circuit`.
- **Role & Skill Aktif**: `micron-firmware-protocol`, `micron-mcp-backend`, `micron-desktop-ui`, `micron-qa-hil-verifier`.
- **Definition of Done (DoD)**:
  - Grafik tegangan (V), arus (mA), dan daya (mW) tampil *real-time* di Desktop UI dan terbaca via MCP Resource `iot://telemetry/power`.
  - **Zero-Fake Telemetry (`QA-02`)**: Jika sensor/bridge dilepas, UI dan MCP menampilkan `HARDWARE_NOT_CONNECTED` / `SENSOR_DISCONNECTED`.
  - **Electrical Hazard (`QA-03`)** & **Bridge Flash-Lock (`QA-06`)**: Guardrail memblokir 5V->GPIO ESP32, output pada GPIO34, overcurrent, dan menolak `flash_firmware` ke port Diagnostic Bridge.

## Milestone 4: Full IoT Stack (MQTT, WebSocket, Cache & DB Schema)
- **Fokus**: Integrasi broker MQTT lokal (`embedded` + opsional `mosquitto`), WebSocket bridge, offline cache 2 lapis (MCU Ring Buffer/LittleFS + Desktop SQLite WAL), dan generator skema `sqlite` & `postgresql_timescale`.
- **Role & Skill Aktif**: `micron-mcp-backend`, `micron-firmware-protocol`, `micron-system-architect`, `micron-qa-hil-verifier`.
- **Definition of Done (DoD)**:
  - **End-to-End IoT (`QA-08`)**: AI Agent men-generate firmware ESP32 MQTT + menjalankan broker lokal + memantau payload masuk lewat `iot://mqtt/messages/tail` dan MQTT Inspector UI.
  - Template DDL `sqlite_schema.sql` dan `timescaledb_schema.sql` serta mekanisme *offline cache* tervalidasi lewat integration test.
