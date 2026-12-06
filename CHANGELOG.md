# Changelog

All notable changes to **micronApp** are documented in this file.

## [1.0.0] - 2026-12-06

### Added
- **Core MCP Engine (`services/mcp-engine/`)**:
  - Single-Owner Serial Multiplexer with Windows `\\.\COM10+` normalization, per-port async mutex, and Auto-Release/Auto-Resume during flashing (`QA-01`).
  - Official MCP Streamable HTTP server (`/mcp/`, 7 Resources & 25 Tools) + `stdio` Thin Proxy (auto-discovers running GUI daemon via `engine.lock.json` to eliminate COM port conflicts).
  - Pure/Raw ASGI Local Security Middleware (`Authorization: Bearer`, Host & Origin Guard, CORS `204` preflight, `shell=False` subprocess enforcement, workspace path sandboxing).
  - Accurate ESP32 silicon auto-detection (`detect_esp_chip` via `esptool` supporting v4 & v5 output formats).
  - Electrical Safety Guardrail (7 deterministic checks: 3.3V vs 5V logic, input-only pins, strapping pins, ADC2+WiFi conflict, current budget, I2C address collision, inductive load & common GND).
  - Zero-Setup Local Context & Cache Manager (SQLite WAL for custom rules, chat memory, library search cache, and MQTT outbox).
  - Embedded Local MQTT Hub + separated SQLite and PostgreSQL/TimescaleDB DDL generators.
  - PlatformIO OTA WiFi flashing (`upload_ota`) and ESP32 4MB Partition Table preset generator (`partitions.csv`).
- **Standalone Desktop IDE (`apps/desktop/`)**:
  - React 18 + TypeScript strict + Vite 6 + 100% offline Monaco Editor & side-by-side Monaco `DiffEditor` preview + Tauri v2 Rust shell & capabilities.
  - Real-time customizable resizable IDE grid (drag splitters, `Expand Console`, `Hide/Show Left & Right`, `localStorage` persistence).
  - Multi-Serial Split Monitor (`Single View` & `Split Dual-COM` with independent port filters & send bars, 18 standard MCU baudrates including `74880`).
  - Interactive SVG Board Pinout Diagram (`BoardPinoutSvg`) driven directly by Knowledge Base JSON.
  - Live Serial Plotter (SVG waveform parser), Library Manager (PlatformIO Registry + Custom Library Scaffold), Board & Project Manager, Wiring Guardrail UI, and Dual-Board Diagnostic Bridge Flasher.
  - Integrated `AI Chat & Terminal` panel with SSE streaming (`agy`, `claude`, `codex`), Markdown/code rendering, `Preview Diff`, Context & Cache Manager, and sandboxed dev terminal.
- **Firmware (`firmware/`)**:
  - Hardware Diagnostic Bridge (`firmware/diagnostic-bridge/`) implementing NDJSON v1.1, INA219 power telemetry, `identify` handshake (Flash-Lock protection), `i2c_scan`, and honest `connected: false` reporting.
  - ESP32 MQTT + 2-Tier Offline Cache template (`firmware/templates/esp32-mqtt-offline-cache/`, RAM Ring Buffer + LittleFS FIFO).
- **Verified Knowledge Base (`knowledge-base/`)**:
  - 4 JSON Schemas (Draft 2020-12) + 13 datasheet-verified JSON files (`esp32-devkit-v1`, `esp32-s3-devkitc-1`, `esp32-c3-supermini`, `arduino-uno-r3`, 7 sensors/actuators, USB VID/PID registry, and deterministic error patterns).
