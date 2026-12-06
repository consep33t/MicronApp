# micronApp — Open-Source AI IoT Desktop IDE & Hardware Workbench

[![CI](https://github.com/consep33t/MicronApp/actions/workflows/ci.yml/badge.svg)](https://github.com/consep33t/MicronApp/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/github/v/release/consep33t/MicronApp)](https://github.com/consep33t/MicronApp/releases)

**micronApp** is a local-first, open-source Desktop IDE and hardware workbench for **ESP32** and **Arduino** development. It combines a Monaco C++ editor, PlatformIO build/flash pipeline, single-owner Windows/Linux/macOS Serial Multiplexer, electrical safety validation backed by datasheet JSON files, a full-page interactive hardware topology viewer, a custom drag-and-drop IoT controller dashboard, local MQTT/Blynk/SQLite tooling, sensor calibration, and native **Model Context Protocol (MCP)** integration for external AI coding agents (`agy`, Claude Code, and Codex).

> For detailed step-by-step instructions on every workspace and feature, see the **[Complete User Guide](docs/USER_GUIDE.md)**.

---

## Table of Contents

1. [Architecture Overview](#architecture-overview)
2. [Core Workspaces (Multi-Tab Full-Page Routes)](#core-workspaces-multi-tab-full-page-routes)
3. [Supported Hardware Knowledge Base](#supported-hardware-knowledge-base)
4. [Prerequisites](#prerequisites)
5. [Installation](#installation)
6. [Quick Start](#quick-start)
7. [Connecting AI CLI Agents (MCP)](#connecting-ai-cli-agents-mcp)
8. [MicronLink C++ Library](#micronlink-c-library)
9. [Electrical Safety & Hardware Honesty Rules](#electrical-safety--hardware-honesty-rules)
10. [Testing & Verification](#testing--verification)
11. [Project Structure](#project-structure)
12. [Contributing & License](#contributing--license)

---

## Architecture Overview

```mermaid
flowchart LR
    UI["Desktop UI / Browser Tabs\n(/ , /controller , /topology , /lab)"] <-->|"HTTP + WS (Bearer Token, 127.0.0.1)"| Engine["Python Core Engine\n(FastAPI + MCPServer /mcp)"]
    CLI["AI CLI Agents\n(agy / Claude Code / Codex)"] <-->|"MCP Streamable HTTP / stdio Proxy"| Engine
    Engine <--> Mux["Single-Owner Serial Multiplexer\n(Auto-release COM on flash)"]
    Engine <--> PIO["PlatformIO & esptool Wrapper\n(shell=False, sandboxed)"]
    Engine <--> DB["SQLite WAL Cache\n(Telemetry, Rules, Dashboards, Calibration)"]
    Engine <--> KB["Verified JSON Knowledge Base\n(6 Boards, 15 Components, Safety Rules)"]
    Mux <--> MCU["Target MCUs\n(ESP32 / ESP32-C3 / S3 / C6 / Arduino)"]
    Mux <--> Bridge["Optional Diagnostic Bridge\n(INA219 / INA226 NDJSON v1.1)"]
```

- **Localhost Security**: The backend binds strictly to `127.0.0.1`, validates `Host` and `Origin` headers, and requires a per-session `Authorization: Bearer <token>` generated at startup in `%LOCALAPPDATA%\micronApp\engine.lock.json` (Windows) or `~/.local/share/micronApp/engine.lock.json` (Linux/macOS).
- **Single-Owner Serial Multiplexer**: Prevents Windows `Access is denied` (`COMx`) lock collisions by automatically pausing active serial monitors before `pio run -t upload` or `esptool` chip probing, then resuming the stream afterward.
- **No Simulated Telemetry**: If an INA219/INA226 Diagnostic Bridge is not physically connected, electrical telemetry explicitly reports `HARDWARE_NOT_CONNECTED` rather than fabricated readings.

---

## Core Workspaces (Multi-Tab Full-Page Routes)

The IDE provides four full-screen browser workspaces accessible from the top navigation bar (opens in a dedicated browser tab with your session token preserved):

| Route | Workspace | Purpose |
| :--- | :--- | :--- |
| `/?token=...` | **Main IDE** | Offline Monaco C++ Editor (`JetBrains Mono`), Project/File Explorer, **Firmware Starter Template Gallery**, Multi-Board Serial Monitor (live regex/keyword filter, **SQLite Command Macros**, timestamps, auto-scroll pause, `.log`/`.csv` export, **ESP32 Crash & Backtrace Decoder** with `addr2line`), **Memory & Partition Map Analyzer** (visual Flash layout, `partitions.csv` validator/editor, real ELF section/symbol bloat table), upgraded **Serial Plotter**, PlatformIO Compile/Flash, **Sanitized Diagnostics Bundle Exporter**, AI Agent Chat & Sandboxed Terminal, and Electrical Telemetry + Circuit Diagnosis. |
| `/controller?token=...` | **MicronLink Controller** | Full-page custom IoT dashboard builder with **collision-free 12-column Drag-and-Drop**, **3-edge live resizing (`e`, `s`, `se`)**, **Edit Layout / Live Run lock toggle**, **Session Telemetry Recorder & CSV Exporter**, 10 widget types (Toggle, Push Button, PWM Slider, Arc Gauge, Numeric Stat, Status LED, RGB Picker, Motor D-Pad, Signal Chart, Mini Console), Calibration Profile binding, SQLite-persisted **Automation Rules (`IF/THEN`)**, multiple named dashboards, and JSON Export/Import. |
| `/topology?token=...` | **Live Hardware Topology** | Full-page interactive circuit, pinout, power, and data-flow schematic. Toggle verified modules from the Knowledge Base to generate color-coded wiring (VCC, Common GND, shared I2C buses, GPIO), live datasheet peak current budget (`mA / 500 mA USB`), electrical hazard alerts, active firmware pin states (`HIGH`/`LOW`), inline 2-point sensor calibration, and **one-click compile-ready C++ Wiring Sketch Generation** (`src/main.cpp` + `lib_deps`). |
| `/lab?token=...` | **IoT Stack & Calibration Lab** | Split workspace containing the **Local MQTT Hub**, secret-safe **Blynk IoT C++ Generator**, **SQLite & TimescaleDB DDL Generator + Read-Only SQL Explorer + CSV Exporter**, **Multi-Point Linear Sensor Calibration Lab** (with regression plot & `include/calibration_*.h` export), **AI Trial & Error Experiment Lab** (with a 3-attempt Circuit Breaker), **Hardware Engineering Calculators** (LED E24 resistor, Voltage Divider, NXP UM10204 I2C Pull-Up, Battery/Deep-Sleep runtime, ESP32 LEDC PWM), and **Protocol & CRC Lab** (32-bit Register Bitfield grid, CRC-8/16-Modbus/CCITT/32, IEEE-754 Float32 bytes, Modbus-RTU frame builder & checker). |

---

## Supported Hardware Knowledge Base

All board pinouts, voltage limits, strapping pin warnings, and component power ratings are stored in schema-validated JSON files under [`knowledge-base/`](knowledge-base/) with official datasheet provenance:

### Boards (`knowledge-base/boards/`)
| Board ID | MCU | Logic Voltage | Notes |
| :--- | :--- | :--- | :--- |
| `esp32-devkit-v1` | ESP32-D0WD-V3 | 3.3V | Dual-core, WiFi/BT, ADC2+WiFi conflict rules, strapping pin guards |
| `esp32-c3-supermini` | ESP32-C3 (RISC-V) | 3.3V | Native USB-JTAG/Serial (`0x303A:0x1001`), compact GPIO map |
| `esp32-s3-devkitc-1` | ESP32-S3 | 3.3V | Native USB OTG, octal SPI/PSRAM pin guards |
| `esp32-c6-devkitc-1` | ESP32-C6 (RISC-V) | 3.3V | WiFi 6 + Thread/Zigbee (802.15.4) |
| `arduino-uno-r3` | ATmega328P | 5.0V | Classic AVR 5V logic profile |
| `arduino-mega-2560` | ATmega2560 | 5.0V | Extended GPIO, 4x Hardware UART |

### Components (`knowledge-base/components/`)
`ads1115`, `aht20`, `bh1750`, `bme280`, `dht11`, `ds18b20`, `hc-sr04`, `ina219`, `ina226`, `mpu6050`, `relay-module-5v`, `sg90-servo`, `ssd1306-oled`, `vl53l0x`, `ws2812b-strip`

---

## Prerequisites

- **Python 3.12+** and **[uv](https://docs.astral.sh/uv/)** (recommended for Python virtual environment & dependency sync)
- **Node.js 20+** and **npm 10+** (for the React + TypeScript + Vite UI)
- **Git**
- *(Optional, for native desktop binary)* **Rust / Cargo** (Tauri v2 shell in `apps/desktop/src-tauri/`)
- *(Optional, for hardware flashing)* USB-UART drivers (CP210x / CH340 / Espressif Native USB)

---

## Installation

### 1. Clone the Repository

```bash
git clone https://github.com/consep33t/MicronApp.git
cd MicronApp
```

### 2. Install Python Backend (`services/mcp-engine`)

```bash
cd services/mcp-engine
uv sync --python 3.12
uv pip install --python .venv/bin/python -e . --no-deps
```

*(On Windows PowerShell, replace `.venv/bin/python` with `.venv\Scripts\python.exe`.)*

### 3. Install Desktop UI Dependencies (`apps/desktop`)

```bash
cd ../../apps/desktop
npm ci
```

---

## Quick Start

### Option A: One-Command Launch (Windows PowerShell)

From the repository root:

```powershell
.\scripts\start-micronapp.ps1
```

This starts the local Python MCP Engine on `127.0.0.1:8765`, reads the generated session token from `engine.lock.json`, starts the Vite UI on `http://localhost:1420`, and prints the authenticated URL.

### Option B: Manual Two-Terminal Launch (Windows / macOS / Linux)

**Terminal 1 — Start Python Core MCP Engine:**
```bash
# Windows PowerShell
.\services\mcp-engine\.venv\Scripts\python.exe -m mcp_engine.server --workspace . --port 8765

# macOS / Linux
./services/mcp-engine/.venv/bin/python -m mcp_engine.server --workspace . --port 8765
```

**Terminal 2 — Start Desktop UI:**
```bash
cd apps/desktop
npm run dev
```

Read your session token from `%LOCALAPPDATA%\micronApp\engine.lock.json` (Windows) or `~/.local/share/micronApp/engine.lock.json` (Linux/macOS), then open:

```text
http://localhost:1420/?token=<YOUR_SESSION_TOKEN>
```

---

## Connecting AI CLI Agents (MCP)

micronApp exposes a standard **MCP Streamable HTTP** endpoint at `http://127.0.0.1:8765/mcp` and a lightweight `stdio` proxy (`python -m mcp_engine.stdio_server`) for clients that require stdio transport.

### Example `.mcp.json` (Local — Do Not Commit Tokens)

```json
{
  "mcpServers": {
    "micronApp": {
      "command": "services/mcp-engine/.venv/Scripts/python.exe",
      "args": ["-m", "mcp_engine.stdio_server"]
    }
  }
}
```

### Registered MCP Tools & Resources

- **Resources**: `iot://ports`, `iot://project/status`, `iot://serial/{port}/tail`, `iot://telemetry/power`, `iot://kb/boards`, `iot://kb/components`, `iot://context/local`
- **Tools**: `list_connected_devices`, `detect_esp_chip`, `compile_firmware`, `flash_firmware`, `open_serial`, `close_serial`, `send_serial_command`, `reset_board`, `read_electrical_telemetry`, `diagnose_circuit`, `recommend_components_and_pins`, `validate_wiring_plan`, `create_project`, `install_micronlink_lib`, `configure_mqtt_hub`, `mqtt_publish`, `mqtt_read_messages`, `generate_blynk_template`, `generate_iot_db_schema_tool`, `query_local_telemetry_db`, `compute_sensor_calibration`, `create_experiment_run`, `record_experiment_iteration`

---

## MicronLink C++ Library

micronApp includes an installable C++ library at [`firmware/libs/MicronLink/`](firmware/libs/MicronLink/) compatible with PlatformIO and Arduino. Click **Install MicronLink C++ Lib** inside `/controller` or `/topology` (or call `install_micronlink_lib` via MCP) to copy it into `<project>/lib/MicronLink/`.

```cpp
#include <Arduino.h>
#include <MicronLink.h>

void onLedCommand(uint8_t vpin, const char* value) {
  int state = atoi(value);
  digitalWrite(2, state ? HIGH : LOW);
  MicronLink.reportPinState(2, "OUT", state ? 1 : 0);
}

void setup() {
  Serial.begin(115200);
  pinMode(2, OUTPUT);
  MicronLink.begin("esp32-node-1", Serial);
  MicronLink.onVirtualPin(0, onLedCommand);
  MicronLink.setCalibration(1, 0.000806f, 0.0f);
}

void loop() {
  MicronLink.loop();
}
```

---

## Electrical Safety & Hardware Honesty Rules

- **Voltage & Pin Validation**: Validates 3.3V vs 5V logic levels, input-only pins (`GPIO34–39` on ESP32), strapping pins, ADC2 + WiFi conflicts, I2C address collisions, inductive load flyback protection, Common GND, and total current budget against USB supply limits.
- **Diagnostic Bridge Flash-Lock**: `flash_firmware` refuses to overwrite a COM port identified as a `diagnostic_bridge` via the `identify` handshake unless explicitly overridden.
- **Sandboxed Subprocesses & SQL**: All CLI executions (`pio`, `esptool`) use `subprocess` with `shell=False` and list arguments; the SQLite Explorer strictly enforces read-only `SELECT`/`PRAGMA` queries.
- **Circuit Breaker**: Automated trial-and-error experiment runs automatically trip (`CIRCUIT_BREAKER_TRIPPED`) after 3 consecutive failed iterations so users can inspect logs before retrying.

---

## Testing & Verification

Run the full automated verification suite locally (matches [`.github/workflows/ci.yml`](.github/workflows/ci.yml)):

```bash
# 1. Validate all 23 Knowledge Base JSON files against schemas
services/mcp-engine/.venv/bin/python tests/validate_knowledge_base.py

# 2. Backend Lint, Typecheck & Unit/E2E Tests (23 tests)
cd services/mcp-engine
.venv/bin/ruff check mcp_engine ../../tests
.venv/bin/mypy mcp_engine
PYTHONPATH=../..:. .venv/bin/python -m pytest -v ../../tests

# 3. Desktop UI Typecheck, Lint & Production Build
cd ../../apps/desktop
npm run typecheck
npm run lint
npm run build
```

---

## Project Structure

```text
micronApp/
├── .github/workflows/ci.yml        # Automated CI (KB + Python + Desktop UI)
├── apps/desktop/                   # React + TypeScript + Vite + Monaco + Tauri v2 shell
│   └── src/components/             # IDE, Controller (/controller), Topology (/topology), Lab (/lab)
├── docs/                           # Architecture specs, User Guide, QA reports
├── firmware/
│   ├── diagnostic-bridge/          # INA219/INA226 NDJSON v1.1 hardware bridge firmware
│   ├── libs/MicronLink/            # Installable PlatformIO/Arduino C++ library
│   └── templates/                  # ESP32/Arduino firmware templates
├── knowledge-base/                 # Schema-validated boards, components & diagnostics JSON
├── scripts/                        # Local launcher scripts
├── services/mcp-engine/            # FastAPI + MCPServer + Serial Mux + Lab/SQLite Engine
└── tests/                          # Layer 1 CI, virtual serial & E2E HTTP integration tests
```

---

## Contributing & License

Contributions (new board JSON profiles, sensor definitions, widgets, bug fixes) are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and ensure all Knowledge Base additions include verified datasheet provenance and pass `tests/validate_knowledge_base.py`.

Licensed under the **[MIT License](LICENSE)** — Copyright © 2026 Consep33t.
