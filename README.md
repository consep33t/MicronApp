# micronApp — Open-Source AI IoT Desktop IDE (MCP-Native)

**micronApp** is an open-source, standalone Desktop IDE for **ESP32** (ESP32, ESP32-C3, ESP32-S3) and **Arduino** development built with **Model Context Protocol (MCP)** at its core. It connects seamlessly to external CLI agents (`agy`, Claude Code, Codex) and includes a built-in streaming AI Chat, Single-Owner Serial Multiplexer (zero Windows `Access Denied` port conflicts), 100% offline Monaco Editor, Interactive SVG Pinout Inspector, Electrical Safety Guardrails, and Hardware Diagnostic Bridge support.

---

## Key Features

- **Single-Owner Serial Multiplexer (Anti-Port Busy)**: Desktop Serial Monitor and MCP AI Agents share the same physical COM port simultaneously. Calling `flash_firmware` automatically pauses the UI stream (`PORT_PAUSED_FOR_FLASH`), releases DTR/RTS cleanly, flashes via PlatformIO/esptool, and resumes (`PORT_RESUMED`).
- **Multi-Board Hot-Plug & Exact Chip Auto-Detection**: Auto-polls USB ports, identifies USB VID/PID (`CP2102`, `CH340`, `FTDI`, `Espressif Native USB 0x303A:0x1001`, `Arduino`), and probes exact ESP32 silicon model, revision, crystal, MAC, and flash size via `esptool`.
- **Multi-Serial Split Monitor & 18 Standard Baudrates**: Monitor two MCUs side-by-side (`Single View` or `Split Dual-COM`) with full baudrate support (`300` to `2000000`, including `74880` for ESP ROM boot logs) and a real-time **Serial Plotter**.
- **Interactive SVG Pinout Inspector & 7 Electrical Safety Guardrails**: Verified local Knowledge Base JSON (`esp32-devkit-v1`, `esp32-c3-supermini`, `esp32-s3-devkitc-1`, `arduino-uno-r3`, and common sensors/actuators) blocks 5V-to-3.3V hazards, output on `INPUT_ONLY` pins, strapping conflicts, `ADC2 + WiFi` conflicts, I2C address collisions, and USB overcurrent budgets.
- **Zero-Setup AI Agent Chat & Local Context Manager**: Built-in SSE streaming chat (`agy`, `claude`, `codex`) that automatically injects active boards, project state, serial tail, custom rules, and local MCP credentials from SQLite WAL cache — no manual prompt setup needed.
- **Full Microcontroller Toolchain UI**:
  - **100% Offline Monaco Editor** + **Side-by-Side Diff Preview** (`Apply to Editor` / `Close Diff`)
  - **Customizable Resizable Grid Layout** (drag splitters, `Expand Console`, `Hide/Show Sidebars`, persisted in `localStorage`)
  - **Library Manager** (live PlatformIO Registry search + SQLite offline cache + 1-click Install + Custom Library Scaffolder)
  - **Board & Project Manager** (create projects, search 1,000+ PlatformIO boards, `Clean` / `Build FS` / `Upload FS`, **OTA WiFi Flash**, and **ESP32 4MB Partition Table Editor**)
  - **Hardware Diagnostic Bridge (`firmware/diagnostic-bridge/`)**: INA219 NDJSON v1.1 power telemetry with mandatory `identify` handshake (**Bridge Flash-Lock** prevents accidentally overwriting your diagnostic bridge) and strict **Zero-Fake Telemetry** (`HARDWARE_NOT_CONNECTED` when detached).

---

## Architecture

```text
micronApp/
├── apps/desktop/                 # React 18 + TypeScript + Offline Monaco + Tauri v2 Rust shell
├── services/mcp-engine/          # Python FastAPI + MCPServer (/mcp) + stdio Thin Proxy + Serial Multiplexer
├── firmware/
│   ├── diagnostic-bridge/        # C++ PlatformIO firmware (INA219 + NDJSON v1.1 + identify flash-lock)
│   └── templates/                # ESP32 Unified Namespace MQTT + RAM Ring Buffer/LittleFS offline cache
├── knowledge-base/
│   ├── schemas/                  # Draft 2020-12 JSON Schemas (provenance required)
│   ├── boards/                   # Verified MCU board pinouts (ESP32, ESP32-C3, ESP32-S3, Arduino Uno)
│   ├── components/               # Verified sensor & actuator specs (INA219, INA226, BME280, DHT11, etc.)
│   └── diagnostics/              # USB VID/PID registry & deterministic error pattern catalog
├── scripts/                      # Portable startup helper scripts
├── tests/                        # Layer 1 automated QA suite (QA-01..QA-08) & Knowledge Base validator
└── docs/                         # Architecture, MCP spec, Electrical Diagnostics, IoT Stack, & QA reports
```

---

## Quick Start (Windows / Cross-Platform)

### Prerequisites
- **Python 3.11+** & **[`uv`](https://docs.astral.sh/uv/)**
- **Node.js 20+** & **npm**
- *(Optional, for native `.exe`/`.msi` Tauri desktop packaging)* **Rust (`rustup` / `cargo`)**
- *(Windows USB Drivers)* Install **Silicon Labs CP210x** or **WCH CH340** driver if your ESP32/Arduino uses an external USB-UART bridge. Native USB boards (`ESP32-C3` / `ESP32-S3`) work out of the box on Windows 10/11.

### Option A: One-Command Launch (Windows PowerShell)
```powershell
.\scripts\start-micronapp.ps1
```
This script bootstraps `.venv` via `uv`, installs frontend dependencies if needed, starts the local MCP Engine (`127.0.0.1:8765`) + Desktop UI (`http://localhost:1420`), and opens your browser with the active session token automatically.

### Option B: Manual Setup
1. **Install Python MCP Engine & PlatformIO CLI**:
   ```powershell
   cd services/mcp-engine
   uv sync --python 3.12
   uv pip install --python .venv/Scripts/python.exe -e . --no-deps
   ```
2. **Start the Core MCP Engine**:
   ```powershell
   .venv/Scripts/python.exe -m mcp_engine.server --workspace ../.. --port 8765
   ```
   The engine generates a 256-bit session token and writes runtime discovery info to `%LOCALAPPDATA%\micronApp\engine.lock.json` (or `~/.micronApp/engine.lock.json`).
3. **Install & Start the Desktop UI**:
   ```powershell
   cd apps/desktop
   npm install
   npm run dev
   ```
4. **Open in Browser**:
   Read `token` from `engine.lock.json` and open:
   ```text
   http://localhost:1420/?token=<your-session-token>
   ```

---

## Connecting External AI Agents (`agy`, Claude Code, Codex)

Copy `.mcp.json.example` to `.mcp.json` (ignored by git) and adjust the Python path for your OS:

```json
{
  "mcpServers": {
    "micron-app": {
      "command": "${workspaceFolder}/services/mcp-engine/.venv/Scripts/python.exe",
      "args": [
        "-m",
        "mcp_engine.stdio_server",
        "--workspace",
        "${workspaceFolder}"
      ],
      "env": {
        "MICRON_KB_PATH": "${workspaceFolder}/knowledge-base"
      }
    }
  }
}
```

`mcp_engine.stdio_server` acts as a **Thin Proxy**: if the Desktop GUI engine is running, it forwards all JSON-RPC calls over authenticated local HTTP to the active daemon (zero COM port conflicts); if headless, it runs as the single-owner daemon automatically.

---

## Security & Electrical Safety Model

- **Local-Only Auth**: Binds strictly to `127.0.0.1`, enforces `Authorization: Bearer <session_token>`, validates `Host` and `Origin` headers (blocking DNS rebinding & CSWSH), and executes all CLI tools with `subprocess(..., shell=False)`.
- **Zero-Fake Telemetry**: If no Diagnostic Bridge / INA219 is attached, both UI and MCP return `HARDWARE_NOT_CONNECTED` or `SENSOR_DISCONNECTED`.
- **Diagnostic Bridge Flash-Lock**: `flash_firmware` refuses to overwrite any port responding with `"role": "diagnostic_bridge"` unless explicitly confirmed.

---

## Running Automated Tests

```powershell
# 1. Knowledge Base JSON Schema validation
services\mcp-engine\.venv\Scripts\python.exe tests\validate_knowledge_base.py

# 2. Backend linter, type-checker, and full QA suite (QA-01..QA-08)
cd services\mcp-engine
.venv\Scripts\ruff.exe check mcp_engine ..\..\tests
.venv\Scripts\mypy.exe mcp_engine
$env:PYTHONPATH = "..\..;."
.venv\Scripts\python.exe -m pytest -v ..\..\tests

# 3. Desktop UI typecheck, lint, and production build
cd ..\..\apps\desktop
npm run typecheck
npm run lint
npm run build
```

---

## License

Released under the **MIT License**. See [LICENSE](LICENSE) for details.
