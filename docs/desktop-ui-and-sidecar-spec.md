# Spesifikasi Aplikasi Desktop Standalone — Tauri v2 + React + Sidecar (`micronApp`)

Dokumen ini menjelaskan manajemen lifecycle sidecar, tata letak 4 panel IDE, serta kontrak **Multiplexed WebSocket dua arah** antara Desktop UI dan Core Engine.

---

## 1. Manajemen Sidecar (Tauri v2 Rust -> Python MCP Engine)

1. **Startup & Discovery**:
   - Saat aplikasi desktop dibuka, Rust backend di `apps/desktop/src-tauri/` men-spawn proses `services/mcp-engine` dengan argumen `--parent-pid <tauri_pid>`.
   - Engine memilih port bebas (`8765–8799`), membuat session Bearer token, dan menulis `%LOCALAPPDATA%\micronApp\engine.lock.json`.
   - **Healthcheck**: Tauri menunggu `GET http://127.0.0.1:<port>/health` mengembalikan `200 OK` (timeout 15 detik dengan pesan diagnostik jelas bila gagal) sebelum membuka workspace UI.
2. **Graceful Shutdown & Anti-Zombie**:
   - Saat jendela aplikasi ditutup, Tauri mengirim sinyal terminasi bersih ke sidecar agar semua port COM dan koneksi SQLite ditutup.
   - Jika Tauri crash mendadak, **Parent PID Watchdog** di Python otomatis mematikan sidecar dalam <= 2 detik.
3. **Tauri v2 Security Capabilities**:
   - Gunakan `capabilities` minimal (*least privilege*): akses FS terbatas pada workspace yang dipilih user lewat dialog native.

---

## 2. Tata Letak Workspace IDE (4 Panel Utama)

1. **Sidebar Kiri (Explorer & Hardware)**:
   - **File Tree** proyek (`src/`, `lib/`, `platformio.ini`).
   - **Connected Devices**: daftar port COM aktif, deteksi board otomatis, badge role (`Target` / `Diagnostic Bridge`), tombol *Connect/Disconnect*, *Flash*, dan *Reset*.
   - **Pinout Inspector**: visualisasi pin board dari `knowledge-base/boards/` yang menandai pin terpakai, *strapping pins*, *input-only*, dan peringatan bahaya elektrikal.
2. **Panel Tengah Atas (Monaco Editor)**:
   - Syntax highlighting C++/JSON/INI.
   - *Auto-reload* otomatis saat AI Agent mengubah file lewat MCP (`FILE_CHANGED` event) dengan indikator visual diff/perubahan.
3. **Panel Tengah Bawah (Tabbed Console)**:
   - **Serial Monitor**: *Virtualized list* (tahan ribuan baris/detik tanpa freeze), input kirim perintah, pemilih baudrate, toggle UTF-8/Hex, dan banner status `PAUSED_FOR_FLASH`.
   - **Build Output**: Log asli `pio run` dengan highlight error baris kode yang bisa diklik langsung ke Monaco Editor.
   - **MQTT Inspector**: Live monitor topik & payload broker lokal.
4. **Panel Kanan (Electrical Telemetry & Agent Activity)**:
   - Grafik *real-time* Tegangan (V), Arus (mA), dan Daya (mW) dari Diagnostic Bridge. Jika tidak terhubung, wajib menampilkan status eksplisit **`HARDWARE_NOT_CONNECTED`** (nol dummy data).
   - **Agent Activity Feed**: Log transparan setiap MCP Tool yang dipanggil oleh `agy`, Claude Code, atau Codex lengkap dengan status (`running` / `success` / `error`).

---

## 3. Kontrak Multiplexed WebSocket Dua Arah (Auto-Fix)

Satu endpoint terpadu: `ws://127.0.0.1:<port>/ws/events` (wajib autentikasi Bearer token & Origin check).

### A. Engine -> UI (Server Events)
```json
{ "event": "SERIAL_DATA", "port": "COM4", "line": "WiFi connected: 192.168.1.15", "encoding": "utf8", "ts": 1733420001 }
{ "event": "PORT_PAUSED_FOR_FLASH", "port": "COM4", "triggered_by": "mcp_agent" }
{ "event": "PORT_RESUMED", "port": "COM4" }
{ "event": "TELEMETRY_UPDATE", "status": "OK", "bus_v": 4.95, "current_ma": 110.2, "power_mw": 545.49, "ts": 1733420002 }
{ "event": "TELEMETRY_UPDATE", "status": "HARDWARE_NOT_CONNECTED", "bus_v": null, "current_ma": null, "power_mw": null, "ts": 1733420003 }
{ "event": "ELECTRICAL_HAZARD", "severity": "CRITICAL", "message": "Overcurrent detected: 620mA exceeds 500mA USB limit" }
{ "event": "FILE_CHANGED", "rel_path": "src/main.cpp", "triggered_by": "mcp_agent" }
{ "event": "MCP_TOOL_CALLED", "tool": "install_library", "status": "running", "call_id": "c-001" }
{ "event": "MQTT_MESSAGE", "topic": "iot/demo/esp32-01/telemetry", "payload": "{\"temp_c\":28.4}", "ts": 1733420004 }
```

### B. UI -> Engine (Client Commands)
```json
{ "action": "SUBSCRIBE", "topics": ["serial:COM4", "telemetry", "mcp", "mqtt", "files"] }
{ "action": "SERIAL_OPEN", "port": "COM4", "baudrate": 115200 }
{ "action": "SERIAL_CLOSE", "port": "COM4" }
{ "action": "SERIAL_SEND", "port": "COM4", "payload": "status", "append_newline": true }
{ "action": "BOARD_RESET", "port": "COM4", "mode": "normal" }
```
