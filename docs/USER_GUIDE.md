# micronApp User Guide

This guide walks through every workspace and workflow in **micronApp v2.9.0** from initial setup to starter templates, hardware flashing, serial command macros, ESP32 crash decoding, Flash/ELF memory & partition analysis, sanitized diagnostics export, live topology & I2C address remapping, C++ sketch generation, custom drag-and-drop IoT controller creation & CSV session recording, sensor calibration, hardware calculators, protocol/CRC tools, and structured AI-assisted firmware experiments.

---

## 1. Launching micronApp & Session Authentication

When the Python MCP Engine starts (`--port 8765`), it creates a local lockfile with a random session token:

- **Windows**: `%LOCALAPPDATA%\micronApp\engine.lock.json`
- **Linux / macOS**: `~/.local/share/micronApp/engine.lock.json`

Open the Desktop UI in your browser (or via `.\scripts\start-micronapp.ps1`) with that token:

```text
http://localhost:1420/?token=<SESSION_TOKEN>
```

> **Tip**: All topbar workspace links (`↗ Controller`, `↗ Topology`, `↗ IoT & Lab`) automatically forward your `?token=...` into the newly opened browser tab.

---

## 2. Main IDE Workspace (`/?token=...`)

### 2.1 Multi-Board USB Detection & Serial Monitor
1. Connect one or more boards (for example, an ESP32 DevKit V1 on `COM3` and an ESP32-C3 SuperMini on `COM4`).
2. Click **Scan Ports** in the left **Connected Devices** card. Known USB-UART chips (CP210x, CH340, FTDI, Espressif Native USB) are matched automatically against `knowledge-base/diagnostics/usb-ids.json`.
3. Click **Detect Chip** to run `esptool flash-id` (the Serial Multiplexer automatically pauses and releases the COM port, probes the chip, and resumes the monitor).
4. Select your baudrate (including `74880` for ESP boot logs and `115200` / `921600` for runtime telemetry) and click **Open**.
5. If two boards are connected simultaneously, click **Dual-COM** inside the Serial Monitor to watch both streams side-by-side.
6. Use the Serial Monitor toolbar to filter live logs by keyword or regex (`.*`), toggle timestamps (`TS`) or auto-scroll (`Scroll: ON/PAUSED`), open the SQLite-persisted **Macros** bar for one-click AT/MicronLink/custom commands, download captured sessions (`Export .log` / `Export .csv`), or click **Decode Crash** to parse ESP32 `Guru Meditation Error` / `rst:0x...` / `Backtrace:` dumps and resolve exact source lines via `addr2line` against `.pio/build/<env>/firmware.elf`.

### 2.2 Editing, Compiling & Flashing
- Use the **Project Explorer** to open `src/main.cpp`, `platformio.ini`, or `partitions.csv`, or open the **Boards** sidebar tab to create a ready-to-compile project from the **Firmware Starter Templates** gallery (`MicronLink Interactive Node`, `I2C Bus Scanner`, `ESP32 Deep-Sleep`, `PWM Servo`, `WiFi STA Diag`).
- Select the build environment (`env:<name>`) in the topbar—environments are automatically parsed from `platformio.ini`.
- Click **Save**, **Compile**, or **Flash (`COMx`)**. Build logs appear in the **Build Output** tab.
- Open the **Memory & Partitions** tab to inspect the visual ESP32 Flash partition layout (`default`, `min_spiffs`, `huge_app`, `no_ota`), validate & save `partitions.csv` (checking 64KB app alignment, 4KB data alignment, overlaps, and flash capacity), and inspect real `.pio/build/<env>/firmware.elf` section sizes and top Flash/RAM symbols.
- Press **`Ctrl+K`** anytime to open the Command Palette and jump between tabs, launch full-page workspaces, or click **Diag Report** in the topbar to download a secret-sanitized Markdown diagnostics snapshot (tokens and local user paths automatically redacted).

### 2.3 Electrical Telemetry & Circuit Diagnosis (Right Panel)
- Displays live Bus Voltage (`V`), Current (`mA`), and Power (`mW`) plus a sparkline when a **Diagnostic Bridge** (INA219/INA226 running `firmware/diagnostic-bridge`) is attached.
- When no bridge is connected, the panel explicitly shows `HARDWARE_NOT_CONNECTED`.
- Click **Run Circuit Diagnosis** to match recent serial/build logs and electrical readings against `knowledge-base/diagnostics/error-patterns.json` (e.g., brownout detector, USB overcurrent, missing I2C ACK).

### 2.4 AI Chat & Sandboxed Terminal
- Open the **AI Chat & Terminal** console tab to chat directly with installed local CLIs (`agy`, `claude`, `codex`). Active project path, connected COM ports, and recent serial tail are injected automatically via local SQLite context.
- The **Terminal** sub-tab runs sandboxed commands (`pio`, `esptool`, `git`, `python`, `node`, `npm`, `uv`) with `shell=False`.

---

## 3. Custom Drag-and-Drop Controller (`/controller?token=...`)

Click **`↗ Controller`** in the IDE topbar to open the full-page custom controller workbench in a dedicated browser tab.

### 3.1 Connecting Hardware Directly from `/controller`
Use the **Hardware Link** section on the left rail to pick your board (`COM3`/`COM4`), choose baudrate, click **Open / Close / Reset**, and select your **Command Transport**:
- **Hybrid (Serial + MQTT)**: Sends `ML:V<n>=<val>` over Serial AND publishes to the local MQTT topic.
- **Serial Direct (Local)**: Communicates directly with the USB-connected MCU with no broker required.
- **Local MQTT Only**: Publishes/subscribes via the embedded local MQTT hub.

### 3.2 Building & Customizing Your Layout (Edit Mode vs Live Run)
1. Ensure **`Edit Layout: ON`** (amber button in the canvas header) is active. Blueprint 12-column grid lines appear on the canvas.
2. **Add Widgets**: Either **drag any widget directly from the left Widget Palette onto a grid cell**, or click a palette tile to append it. Available widgets:
   - `Toggle Switch`, `Push Button` (momentary), `PWM Slider` (with `0% / 25% / 50% / 75% / 100%` presets), `Arc Gauge`, `Numeric Stat`, `Status LED`, `RGB Picker`, `Motor D-Pad`, `Signal Chart`, and `Mini Console`.
3. **Move Widgets**: Grab the **`⋮⋮` drag handle** in the top-left of any widget card and drag it to any column (`1–12`) and row on the canvas. A dashed cyan ghost shows the exact snapped slot before drop.
4. **Resize Widgets**: Grab the **`↘` corner handle** in the bottom-right of any card and drag horizontally (`w: 2–12` columns) or vertically (`h: 1–4` rows).
5. **Configure Properties**: Click any card to open it in the **Right Widget Inspector**:
   - Edit **Title**, **Virtual Pin (`V0–V31`)**, **Accent Color**, exact **Col X / Row Y / W / H**, **MQTT Topic**, **Min / Max / Unit**, and **Calibration Profile Binding** (applies a saved linear regression `y = mx + b` live to incoming gauge/stat/chart readings!).
   - Click **Duplicate** or **Delete**.
6. **Lock for Operation**: Click **`Edit Layout: ON`** to switch to **`Live Run: LOCKED`** so switches, sliders, and D-Pads can be operated safely without moving cards.
7. **Maximize Canvas**: Click **Hide Palette** and/or **Hide Inspector** for a full-screen control surface.

### 3.3 Multiple Named Dashboards, Automation Rules & JSON Backup
- **Save Layout**: Persists the current dashboard into local SQLite.
- **Session Telemetry Recorder**: Click **`● Record`** in the canvas header to capture real timestamped virtual-pin commands (`tx`) and incoming board readings (`rx`), then click **`Export CSV`** to download the recorded session.
- **Dashboards & JSON tab**: Create and switch between multiple named dashboards (e.g., `default`, `motor-bench`, `greenhouse`), export/import layout JSON, or download a Markdown snapshot report.
- **Rules tab**: Create SQLite-persisted `IF <metric> <op> <threshold> THEN <mqtt_publish | serial_cmd | alert>` automation rules and verify them with **Test Trigger**.

---

## 4. Live Hardware Topology (`/topology?token=...`)

Click **`↗ Topology`** in the IDE topbar to open the full-page interactive circuit, pinout, and data-flow schematic.

1. **Select Target Board**: Use the **Target Board Profile** dropdown on the left rail (`esp32-devkit-v1`, `esp32-c3-supermini`, `esp32-s3-devkitc-1`, `esp32-c6-devkitc-1`, `arduino-uno-r3`, `arduino-mega-2560`).
2. **Add / Remove Modules**: Toggle components (`bme280`, `dht11`, `ds18b20`, `hc-sr04`, `ina219`, `ina226`, `mpu6050`, `relay-module-5v`, `sg90-servo`, `ssd1306-oled`). micronApp calls `/api/wiring/recommend` and `/api/wiring/validate` to route conflict-free pins and draw curved color-coded wires:
   - **Red**: `3V3` / Power rail
   - **Slate**: Common `GND`
   - **Cyan / Indigo**: I2C `SDA` / `SCL` (automatically labeled `SHARED BUS` when multiple I2C sensors share pins)
   - **Emerald**: Signal / GPIO lines (turns **red dashed** if an `ELECTRICAL_HAZARD` such as 5V-on-3.3V or overcurrent is detected)
3. **Power & Safety Card**: Displays the calculated peak current budget (`mA / 500 mA USB`) from component datasheets alongside live INA219/INA226 readings when connected.
4. **Live Active Pins & Pin Inspector**: Click any MCU pin on the chip diagram to read its datasheet constraints (`STRAPPING`, `INPUT-ONLY`, supported peripherals) and send direct test commands (`Send HIGH (1)` / `Send LOW (0)`). When your firmware calls `MicronLink.reportPinState(gpio, mode, val)`, active pins light up live on the chip.
5. **Inline Module Calibration & I2C Address Remapper**: Click any module card on the left of the schematic to change its remappable I2C jumper address (live conflict resolution for shared buses such as `ina219`/`ina226` or `bme280` `0x76`/`0x77`) or run a quick 2-point calibration writing `include/calibration_<module>.h` into your active project.
6. **Generate Compile-Ready C++ Wiring Sketch**: Click **Generate C++ Sketch** in the Topology header to preview verified pin constants, I2C probe & sensor initialization boilerplate (with optional `MicronLink` hook and recommended `platformio.ini` `lib_deps`), copy the code, or write it straight to `<project>/src/main.cpp`.

---

## 5. IoT Stack, Calibration & Trial-Error Lab (`/lab?token=...`)

Click **`↗ IoT & Lab`** in the IDE topbar to open the dual-panel engineering lab.

### 5.1 Left Panel — IoT Stack Studio
- **MQTT Hub**: Test-publish JSON payloads to the Unified Namespace (`iot/{project}/{device}/telemetry`) and inspect live messages.
- **Blynk IoT**: Map Virtual Pins (`V0..V127`), preview secret-safe code (`include/blynk_config.h` with placeholder tokens only + `include/blynk_module.hpp`), and click **Write to Project**.
- **Database & SQLite**:
  - Generate DDL schemas for **SQLite WAL** or **PostgreSQL + TimescaleDB**.
  - Click any local SQLite table pill (`telemetry_logs`, `mqtt_outbox`, `calibration_profiles`, `experiment_runs`, `automation_rules`, `enterprise_dashboards`) to inspect rows in a formatted table, run custom read-only `SELECT` queries, or download a **CSV** export.

### 5.2 Right Panel — Sensor Calibration & AI Trial-Error Lab
- **Sensor Calibration Lab**:
  1. Enter sensor name and unit.
  2. Click **`+ Capture Serial`** to pull the latest real numeric reading from the live Serial buffer, then enter the reference measurement from your calibrated instrument.
  3. Repeat for at least 2 points and click **Compute Linear Fit** or **Compute & Export C++ Header**.
  4. Review `slope`, `offset`, `R²`, `maxErr`, the gridded linear regression plot, and the generated `include/calibration_<sensor>.h` file.
- **AI Trial & Error Lab (Circuit Breaker)**:
  1. Define a tuning goal, target metric, and target threshold (`New Run (Max 3)`).
  2. Log each firmware iteration (or let `agy` / Claude Code / Codex log via MCP tools `create_experiment_run` & `record_experiment_iteration`) with hypothesis, parameter patch, observed value, and pass/fail status.
  3. If 3 consecutive attempts fail, the run automatically transitions to `CIRCUIT_BREAKER_TRIPPED` and blocks further automated retries until you inspect the root cause.
- **HW Calculators**:
  - Offline deterministic bench calculators for **LED Current-Limiting Resistor** (nearest E24 standard + wattage rating), **Voltage Divider** (with 3.3V GPIO safety warning & 12-bit ESP32 ADC count), **I2C Pull-Up Range** (NXP UM10204 100kHz/400kHz), **Battery & Deep-Sleep Runtime**, and **ESP32 LEDC PWM Resolution**.
- **Protocol & CRC**:
  - Offline **32-Bit Register Bitfield** toggle grid with C bitmask output, **CRC-8 Maxim / CRC-16 Modbus / CCITT / CRC-32 IEEE** calculator, **IEEE-754 Float32** endianness byte inspector, and **Modbus-RTU** TX frame builder & RX CRC verifier.

---

## 6. Using the `MicronLink` C++ Library

1. Click **Install MicronLink C++ Lib** inside `/controller` or `/topology`. This copies `firmware/libs/MicronLink/` into `<active_project>/lib/MicronLink/`.
2. Include `#include <MicronLink.h>` in `src/main.cpp`.
3. Call `MicronLink.begin("node-name", Serial)` in `setup()` and `MicronLink.loop()` in `loop()`.
4. Use:
   - `MicronLink.onVirtualPin(0, callback)` — receive commands (`ML:V0=1`) from `/controller`.
   - `MicronLink.virtualWrite(1, value, "C")` — stream live values to `/controller` Gauges, Stat Cards, and Charts.
   - `MicronLink.virtualWriteCalibrated(1, rawAdc, "V")` — apply linear calibration (`setCalibration`) before emitting.
   - `MicronLink.reportPinState(gpio, "OUT", state)` — light up active GPIO pins in `/topology`.

---

## 7. Troubleshooting

| Symptom | Cause & Resolution |
| :--- | :--- |
| **`401 Unauthorized` or `Engine WS: disconnected`** | Session token rotated after restarting the engine. Copy the latest token from `engine.lock.json` or relaunch via `.\scripts\start-micronapp.ps1`. |
| **`Access is denied` on Windows `COMx`** | Another serial terminal (Arduino IDE / PuTTY / VS Code) holds the COM port. Close external monitors and let micronApp's Serial Multiplexer manage the port exclusively. |
| **ESP32 fails to enter flash mode** | Hold the physical `BOOT` button while clicking **Flash**, then release once `Connecting...` succeeds. |
| **`HARDWARE_NOT_CONNECTED` in Electrical Telemetry** | Normal when no INA219/INA226 Diagnostic Bridge is attached. Flash `firmware/diagnostic-bridge` onto a secondary bridge MCU and connect via USB to enable live `V/mA/mW` telemetry. |
| **SQL query rejected in Database Explorer** | Only read-only `SELECT` and `PRAGMA` statements are allowed; mutating keywords (`DROP`, `DELETE`, `UPDATE`, `INSERT`) are blocked by design. |
