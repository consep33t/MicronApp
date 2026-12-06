# Changelog

All notable changes to **micronApp** are documented in this file.

## [2.9.0] - 2026-12-07
### Added
- **Secret-Sanitized Diagnostics & Support Bundle Exporter (`dev_tools.py`, `server.py`, `App.tsx`)**: Added `POST /api/diagnostics/bundle`, MCP tool `export_diagnostics_bundle`, topbar **Diag Report** button, and `Ctrl+K` command generating a clean Markdown diagnostics snapshot (runtime, KB inventory, connected ports, bridge status, ELF memory/partition summary, SQLite table counts, sanitized serial tail) with automatic redaction of Bearer tokens, API keys, and local user home paths.
- **5-Loop QA Audit Report (`docs/qa-reports/v2.9.0-5loop-audit.md`)**: Full regression verification across all 4 routes (`/`, `/controller`, `/topology`, `/lab`), 23 KB JSON specs, 23 automated pytest tests, real PlatformIO firmware compilation, and live visual screenshot checks.

## [2.8.0] - 2026-12-07
### Added
- **Firmware Starter Template Gallery (`templates_gallery.py`, `BoardProjectManager.tsx`)**: Added 5 compile-ready PlatformIO starter templates (`micronlink-telemetry`, `i2c-bus-scanner-diag`, `esp32-deepsleep-node`, `esp32-pwm-servo-controller`, `esp32-wifi-sta-diag`) with live code preview and one-click project scaffolding (`GET /api/templates`, `POST /api/templates/apply`, MCP tool `scaffold_firmware_template`; `micronlink-telemetry` automatically copies bundled `MicronLink` library and verified via real `pio run` compilation).
- **Controller Session Telemetry Recorder (`/controller` -> `EnterpriseController.tsx`)**: Added `● Record` / `■ Stop (N)` toggle and `Export CSV` action in the `/controller` header to capture timestamped real TX commands and incoming MicronLink virtual-pin RX samples cleanly without synthetic data.
- **Serial Plotter MicronLink Format Compatibility (`SerialPlotter.tsx`)**: Extended JSON parser to recognize both `{"ml":"vpin","pin":"V1","val":...}` and `{"ml":"vpin","v":1,"val":...}` packets.

## [2.7.0] - 2026-12-07
### Added
- **SQLite-Persisted Serial Command Macros Deck (`lab_engine.py`, `SerialMonitor.tsx`)**: Added collapsible one-click **Macros** bar in Serial Monitor backed by `serial_macros` SQLite table (`GET /api/serial/macros`, `POST /api/serial/macros`, `POST /api/serial/macros/delete`), pre-seeded with `AT Ping`, `AT+GMR`, `MicronLink V0=1/0`, and `Bridge Identify`, plus inline creation/deletion of custom command buttons.
- **Interactive I2C Address Remapper in `/topology` (`kb.py`, `TopologyCanvas.tsx`)**: Exposes datasheet-verified `available_i2c_addresses` per component so users can change hardware jumper addresses directly in the Topology Inspector (e.g., remapping `ina226` from `0x40` to `0x41` to resolve `I2C_ADDRESS_CONFLICT` with `ina219` and propagate `ADDR_INA226 = 0x41` into generated C++ sketches).
- **Expanded Knowledge Base (23 Verified Files)**: Added datasheet-verified `aht20.json` (I2C Temp/Humid fixed `0x38`) and `vl53l0x.json` (I2C Time-of-Flight Laser Ranging `0x29`, XSHUT remappable `0x30`–`0x32`).

## [2.6.0] - 2026-12-07
### Added
- **Interactive Protocol, Register Bitfield & CRC Lab (`/lab` -> `ProtocolBitTools.tsx`, `protocol_tools.py`)**: Added 4 offline embedded protocol utilities: **32-Bit Register Bitfield Toggle Grid** (live Hex/Dec/C-bitmask), **Multi-Algorithm CRC Calculator** (CRC-8 Maxim/1-Wire, CRC-16 Modbus RTU + LE append bytes, CRC-16 CCITT-FALSE, CRC-32 IEEE, XOR8, Sum8), **IEEE-754 Float32 <-> 4-Byte Hex Inspector** (ABCD / DCBA / Modbus CDAB), and **Modbus-RTU Frame Builder & CRC Verifier**. Also exposed via `POST /api/tools/crc`, `POST /api/tools/modbus-frame`, `POST /api/tools/modbus-verify`, and MCP tool `compute_protocol_crc`.
- **Upgraded Serial Plotter (`SerialPlotter.tsx`)**: Added multi-format parsing (`key=val`, `key:val`, JSON telemetry, and MicronLink `{"ml":"vpin"}` frames), per-channel visibility chips, live `last / min / avg / max` stats, Pause/Resume capture, window size selector (`50 / 120 / 300`), and `.csv` export.

## [2.5.0] - 2026-12-07
### Added
- **Firmware Memory Map & ESP32 Partition Table Studio (`dev_tools.py`, `MemoryPartitionStudio.tsx`)**: Added a dedicated `Memory & Partitions` tab in the IDE console with a visual proportional Flash partition bar (`boot`, `nvs`, `otadata`, `app0`, `app1`, `spiffs`, `coredump`), presets (`default`, `min_spiffs`, `huge_app`, `no_ota`), strict alignment/overlap/capacity CSV validator (`POST /api/partitions/parse`, `POST /api/partitions/save`), and real ELF section + top-symbol analyzer (`GET /api/debug/memory-map`, MCP tools `analyze_firmware_memory_map` & `validate_partition_csv`) running `xtensa-esp32-elf-size` / `nm -S` (`shell=False`) with honest `ELF_NOT_FOUND` reporting when unbuilt.
- **Expanded Knowledge Base (21 Verified Files)**: Added datasheet-verified `ads1115.json` (16-bit I2C ADC `0x48`–`0x4B`), `bh1750.json` (I2C Lux `0x23`/`0x5C`), and `ws2812b-strip.json` (addressable RGB LED 8-LED reference, 480mA peak triggering USB overcurrent checks).

## [2.4.0] - 2026-12-07
### Added
- **ESP32 Crash / Backtrace & Guru Meditation Decoder (`dev_tools.py`, `SerialMonitor.tsx`)**: Parses ESP32/ESP32-C3 panic exceptions (`LoadProhibited`, `StoreProhibited`, `InstrFetchProhibited`, `IllegalInstruction`, `IntegerDivideByZero`, `Interrupt wdt timeout`, `Task watchdog`, `Brownout`), reset reasons (`rst:0x...`), registers (`PC`, `EXCVADDR`, `A0`), and backtrace addresses, then resolves exact function and `file:line` symbols via `xtensa-esp32-elf-addr2line` / `riscv32-esp-elf-addr2line` (`shell=False`) against `.pio/build/<env>/firmware.elf` when present (returning `ELF_NOT_FOUND` honestly when absent). Exposed via `POST /api/debug/decode-crash`, MCP tool `decode_esp_crash_log`, and the **Decode Crash** modal in Serial Monitor.
- **One-Click C++ Wiring Sketch Generator (`dev_tools.py`, `TopologyCanvas.tsx`)**: Converts active `/topology` pin allocations into compile-ready `src/main.cpp` boilerplate (with exact `GPIO`/`I2C` constants, bus probes, optional `MicronLink` hooks via `#if __has_include(<MicronLink.h>)`, and `platformio.ini` `lib_deps` recommendations) via `POST /api/codegen/wiring-sketch`, MCP tool `generate_wiring_cpp_sketch`, and the **Generate C++ Sketch** modal (verified with real PlatformIO `pio run` compilation).
- **Upgraded Serial Monitor (`SerialMonitor.tsx`)**: Added live keyword/regex filtering with match count badge, optional millisecond timestamps (`TS`), auto-scroll pause toggle, and one-click `.log` / `.csv` session export.
- **Hardware Engineering Calculators (`/lab` -> `HardwareCalculators.tsx`)**: Added 5 offline deterministic bench calculators: LED E24 Current-Limiting Resistor, Voltage Divider (with 3.3V GPIO safety indicator & ESP32 12-bit ADC estimate), I2C Pull-Up Range (NXP UM10204 100kHz/400kHz), Battery & Deep-Sleep Runtime Estimator, and ESP32 LEDC PWM Resolution.
- **Expanded Knowledge Base (18 Verified Files)**: Added datasheet-verified `ds18b20.json` (1-Wire temp, 4.7k pull-up), `mpu6050.json` (I2C IMU `0x68`/`0x69`), and `sg90-servo.json` (50Hz PWM, 650mA stall current triggering `OVERCURRENT_BUDGET` & `INDUCTIVE_LOAD` warnings).

## [2.3.1] - 2026-12-06
### Fixed (Binary Decomposition Full-App Audit)
- **MCP `stdio` Proxy (`stdio_server.py`)**: Fixed `/mcp/` trailing slash & enabled `follow_redirects=True` so FastAPI 307 redirects never drop forwarded JSON-RPC responses.
- **SQLite Read-Only Explorer Hardening (`lab_engine.py`)**: Enforced SQLite read-only URI (`?mode=ro`) + `PRAGMA query_only = ON`, blocked `PRAGMA` write assignments (`=`) and SQL comments (`--`, `/*`), and caught `sqlite3.Error` cleanly without HTTP 500.
- **Calibration Math & Header Safety (`lab_engine.py`)**: Added `math.isfinite()` validation (`NaN`/`Inf` rejection), structured input checks, and newline sanitization for generated C++ header comments.
- **File Sandbox & Windows Port Normalization (`server.py`, `config.py`)**: Handled path traversal `PermissionError` cleanly on `/api/file` and accepted case-insensitive `comX` ports in `normalize_windows_port`.
- **Audit Report & Regression Tests**: Added `test_binary_audit_edge_cases_security_sql_and_calibration` (`17/17 pytest`), real `pio run` C++ compile check for `MicronLink`, and published `docs/qa-reports/binary-full-app-audit.md`.

## [2.3.0] - 2026-12-06
### Fixed & Added
- **Collision-Free Live Grid Engine (`apps/desktop/src/utils/gridLayout.ts`)**: Fixed widget overlap bug when dragging, resizing, or dropping palette items onto occupied cells; neighboring widgets now shift down automatically in real-time during drag/resize so zero pairs overlap.
- **Direct 3-Edge Widget Resize (`/controller`)**: Added live right-edge (`ew-resize`), bottom-edge (`ns-resize`), and corner (`nwse-resize`) resize handles updating widget dimensions immediately while dragging.
- **Resizable & Auto-Minimizing Sidebars Across All 4 Workspaces (`useWorkbenchLayout.ts`)**: Added draggable vertical resizer splitters, 1-click minimize (`«`/`»`) into 34px collapsed edge strips, and responsive auto-minimize (`< 1200px` Right, `< 960px` Left + Right) on `/`, `/controller`, `/topology`, and `/lab`.
- **Topology SVG Markup Fix**: Removed stray HTML `<div>` inside `<svg>` in `TopologyCanvas.tsx`.

## [2.2.0] - 2026-12-06
### Added
- **Real Drag-and-Drop & Resizable 12-Column Controller Canvas (`/controller`)**: Added true pointer drag-to-move (`⋮⋮` handle with live cyan blueprint snap ghost), bottom-right corner resizing (`↘`, `w: 2–12`, `h: 1–4`), HTML5 drag-from-palette onto any grid cell, **Edit Layout / Live Run lock toggle**, per-widget accent color swatches, Duplicate action, collapsible Palette & Inspector rails, and SQLite-persisted multi-dashboard profiles (`GET /api/enterprise/dashboards`, `POST /api/enterprise/dashboard/delete`).
- **Complete Official Documentation (`README.md` & `docs/USER_GUIDE.md`)**: Rewrote `README.md` and added `docs/USER_GUIDE.md` covering architecture, prerequisites, Windows/macOS/Linux installation, Quick Start, all 4 full-page routes, MCP tools/resources, `MicronLink` C++ Library usage, calibration, Circuit Breaker experiments, and troubleshooting.

## [2.1.0] - 2026-12-06
### Changed & Fixed
- **Unified Workbench Design System & Typography (`index.html`, `styles.css`)**: Added Google Fonts pairing (`IBM Plex Sans` + `JetBrains Mono` with `tabular-nums` & Monaco ligatures), Golden Ratio (`phi = 1.618`) & Fibonacci spacing scale, custom-styled buttons/inputs/toggles/sliders/data tables, and visual topbar dividers.
- **Full-Page `/controller` Workbench (`EnterpriseController.tsx`)**: Rebuilt into a 3-column workbench (Left Hardware Link + 10-widget Palette + MicronLink C++ Lib installer; Center 12-column dot-grid canvas with 1x/2x cards, 5-preset PWM controls, Default Kit restore; Right live Widget Properties Inspector with Calibration Profile binding & Serial packet tail).
- **Full-Page `/topology` Interactive Schematic (`TopologyCanvas.tsx`)**: Fixed `/api/wiring/recommend` (`component_ids`) and `/api/wiring/validate` (`connections` / `hazards` / `total_estimated_ma`) API integration; added Board Profile selector, Common GND wires, Shared Bus indicators, formatted calibration equations (`4` decimals), live datasheet current budget, and inline 2-point sensor calibration.
- **Full-Page `/lab` Polish (`IotStackStudio.tsx`, `CalibrationExperimentLab.tsx`)**: Upgraded SQLite query viewer to styled HTML data tables, grouped table/CSV pills, added calibration input column headers, and added gridded SVG linear regression plot with axis labels.
- **End-to-End Integration Test (`tests/test_e2e_all_features.py`)**: Added full-route HTTP API E2E suite verifying all 16 automated tests.

## [2.0.1] - 2026-12-06
### Changed
- **Full-Page Multi-Tab Browser Routing**: Added standalone full-screen URL routes (`/controller`, `/topology`, `/lab`) with `↗ Controller`, `↗ Topology`, and `↗ IoT & Lab` new-tab links (`target="_blank"`) in the IDE topbar so users can open the custom controller, hardware topology, and lab workspaces in dedicated browser tabs.
- **Factual Technical Terminology**: Removed exaggerated marketing phrasing (`Zero-Setup`, `Zero-Fake`, `Zero-Cloud`, `Enterprise`) across UI labels, backend docstrings, and library metadata in favor of plain technical descriptions.

## [2.0.0] - 2026-12-06
### Added
- **Installable `MicronLink` C++ Library (`firmware/libs/MicronLink/`)**: PlatformIO/Arduino compatible zero-cloud library (`library.json`, `MicronLink.h/.cpp`, `BasicTelemetry.ino`) supporting Hybrid Serial NDJSON + MQTT Virtual Pins (`V0..V31`), Live GPIO Pin State reporting, Linear Calibration, and Offline Ring Buffer, with one-click installer (`POST /api/libs/install-micronlink` + MCP tool `install_micronlink_lib`).
- **Real-Time Interactive Topology & Data-Flow Canvas (`TopologyCanvas.tsx`)**: Visual live schema of Power/Diagnostic Bridge, Sensor Calibration overlays (`R²`), Active MCU & clickable live GPIO pins (`HIGH`/`LOW`), Serial Mux, Local MQTT Hub, and SQLite WAL with animated data-flow paths.
- **MicronLink Enterprise Controller (`EnterpriseController.tsx`)**: Unlimited zero-cloud IoT dashboard builder (`switch`, `slider`, `gauge`, `rgb`, `joystick`, `chart`), SQLite-persisted **Automation Rule Engine** (`IF metric op threshold THEN mqtt_publish / serial_cmd / alert`), Multi-Device Fleet Switcher, Dashboard JSON Export/Import, and Markdown Snapshot Report Exporter.
- **Usability & Accessibility Polish (`Ctrl+K` Command Palette)**: Instant keyboard navigation (`Ctrl+K` / `Escape`), `min-height: 26px` tap targets, `:focus-visible` focus rings, ARIA labels, and verified 10-Lap Audit Report (`docs/qa-reports/autonomous-10-lap-audit.md`).

## [1.2.0] - 2026-12-06
### Added
- **IoT Stack Studio (`IotStackStudio.tsx` & `lab_engine.py`)**: Interactive **MQTT Hub** (publish/inspect), secret-safe **Blynk IoT** Virtual Pin (`V0..V127`) C++ generator (`include/blynk_config.h` + `include/blynk_module.hpp`), and **Local SQLite & TimescaleDB Explorer** (DDL generator, read-only SQL runner, table row counts, CSV export).
- **Enhanced Electrical Telemetry & Diagnostics (`TelemetryPanel.tsx`)**: Real-time SVG V/mA sparkline trend, one-click `Run Circuit Diagnosis` against `error-patterns.json`, and `Save to SQLite` snapshot for live INA219/INA226 readings (strictly preserving Zero-Fake Telemetry).
- **Sensor Calibration Lab (`CalibrationExperimentLab.tsx`)**: Multi-point OLS linear regression (`slope`, `offset`, `R²`, `max_abs_error`), live serial numeric capture, SQLite profile persistence, and direct export to `include/calibration_<sensor>.h`.
- **AI Closed-Loop Trial & Error Lab**: Structured hardware tuning runs & iteration logs backed by SQLite + MCP tools (`create_experiment_run`, `record_experiment_iteration`) with automatic **Circuit Breaker** enforcement (max 3 failed attempts).

## [1.1.0] - 2026-12-06

### Added
- **GitHub Actions CI/CD (`.github/workflows/ci.yml`)**: Automated pipeline running Knowledge Base JSON Schema validation, Python `ruff` / `mypy` / `pytest`, and Desktop UI `tsc` / `eslint` / `vite build` on every push and PR to `main`.
- **Interactive SVG Wiring Canvas (`WiringCanvasSvg.tsx`)**: Draws live color-coded wire paths between MCU pins and selected sensors in the `Wiring` tab, highlighting electrical hazards (e.g., 5V `hc-sr04` on 3.3V ESP32) with red dashed warning lines.
- **Expanded Community Board Knowledge Base (15 Verified Files)**: Added datasheet-verified `arduino-mega-2560.json` (ATmega2560) and `esp32-c6-devkitc-1.json` (Wi-Fi 6 / Zigbee / Thread RISC-V).
- **Logic Analyzer Provider Interface (`signal_capture.py`)**: Added abstract `SignalCaptureProvider` and `SigrokCliAdapter` (`shell=False`, strict Zero-Fake Telemetry returning `TOOL_NOT_INSTALLED` / `HARDWARE_NOT_CONNECTED` when absent).
- **Vite Code-Splitting (`vite.config.ts`)**: Split `react-vendor` and `monaco-vendor` Rollup chunks for faster IDE startup and cleaner production bundles.

## [1.0.1] - 2026-12-06

### Fixed & Polished
- **Dynamic PlatformIO Environment Sync**: Added `GET /api/project/envs` and a live Topbar `env:<name>` selector so `Compile`, `Flash`, `OTA`, and `PlatformIO Tasks` automatically match `[env:...]` in the active project's `platformio.ini` (instead of hardcoding `esp32-devkit-v1`).
- **Sidebar Horizontal Overflow Fix**: Constrained `.control-stack input/select` (`min-width: 0; max-width: 100%`) and enabled `.btn-row` wrapping so all 4 sidebar tabs (`Explorer`, `Boards`, `Wiring`, `Libraries`) have zero horizontal overflow.
- **Clean WebSocket Teardown**: Eliminated React StrictMode `WebSocket is closed before the connection is established` browser console warning in `useEngineSocket.ts`.
- **Open-Source Package & License Metadata**: Added full MIT license, author, repository URLs, classifiers, and CLI entrypoints (`micron-engine`, `micron-mcp-stdio`) across `services/mcp-engine/pyproject.toml`, `apps/desktop/package.json`, and `apps/desktop/src-tauri/Cargo.toml`, plus `services/mcp-engine/README.md`.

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
