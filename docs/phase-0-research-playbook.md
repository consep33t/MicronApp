# Phase 0 Research Playbook — Panduan Pencarian Data & Eksperimen Pra-Pengembangan (`micronApp`)

Dokumen ini menjadi panduan eksekusi untuk **Role `micron-phase0-researcher`** sebelum pengembangan kode Milestone 1 dimulai. Tujuannya adalah memastikan seluruh keputusan teknis, parser CLI, dan database pinout 100% berbasis **data nyata & sumber primer** (nol asumsi).

---

## Track 1: Riset Protokol MCP & Interoperabilitas Agen
- **Target Output**: `docs/research/track-1-mcp-sdk.md`
- **Checklist**:
  1. Verifikasi versi terbaru SDK Python `mcp` / `fastmcp` yang mendukung transport **Streamable HTTP** (`/mcp`) dan `stdio`.
  2. Verifikasi cara registrasi `Resources`, `Resource Templates` (`iot://serial/{port}/tail`), dan `Tools` dengan validasi Pydantic.
  3. Verifikasi format konfigurasi MCP client aktual untuk `agy`, Claude Code, dan Codex (baik Streamable HTTP dengan header `Authorization` maupun `stdio`).
  4. Uji pola autentikasi middleware ASGI (Bearer Token + Host/Origin validation) pada server Streamable HTTP.

## Track 2: Eksperimen Toolchain CLI & Serial Windows
- **Target Output**: `docs/research/track-2-cli-windows.md`
- **Checklist**:
  1. Verifikasi instalasi & versi lokal: `python --version`, `pio --version`, `node --version`, `rustc --version`, `cargo --version`.
  2. Jalankan dan dokumentasikan struktur JSON asli dari:
     - `pio pkg search "INA219" --json-output`
     - `pio boards esp32 --json-output`
     - `pio run` (format output error compiler + ringkasan RAM/Flash usage)
  3. Uji `pyserial` (`serial.tools.list_ports.comports()`) di Windows: verifikasi format `device`, `vid`, `pid`, `hwid`, `description`, serta perilaku normalisasi `\\.\COMx` dan jeda settle setelah `close()`.
  4. Catat strategi distribusi/isolasi Python environment (`uv` / `.venv`) untuk sidecar Tauri di Windows.

## Track 3: Pengumpulan Dataset Hardware & Datasheet Resmi (Zero-Guessing)
- **Target Output**: File JSON tervalidasi di `knowledge-base/boards/`, `knowledge-base/components/`, dan `knowledge-base/diagnostics/`
- **Aturan Wajib**:
  - Setiap file **WAJIB** lulus validasi terhadap `knowledge-base/schemas/*.json`.
  - Setiap file **WAJIB** memiliki blok `provenance` dengan URL datasheet pabrikan resmi (Espressif, Arduino, TI, Bosch, Adafruit, dll.).
- **Daftar Target Prioritas Awal**:
  - **Boards (`knowledge-base/boards/`)**:
    1. `esp32-devkit-v1.json` (30-pin penuh — melengkapi 13 pin yang hilang di rancangan awal PDF)
    2. `esp32-s3-devkitc-1.json`
    3. `arduino-uno-r3.json`
    4. *(Opsional lanjutan)* `esp32-c3-devkitm-1.json`, `arduino-nano.json`, `arduino-mega-2560.json`
  - **Components (`knowledge-base/components/`)**:
    1. `ina219.json` (Power Telemetry Sensor — Wajib untuk Diagnostic Bridge)
    2. `ina226.json` (Power Telemetry Sensor alternatif presisi tinggi)
    3. `dht11.json` / `dht22.json`
    4. `bme280.json` (I2C Environment Sensor)
    5. `ssd1306-oled.json` (I2C Display)
    6. `hc-sr04.json` (5V Ultrasonic — penting untuk uji guardrail 5V->3.3V!)
    7. `relay-module-5v.json` (Beban induktif — penting untuk uji guardrail driver/flyback!)
  - **Diagnostics & USB Registry (`knowledge-base/diagnostics/`)**:
    1. `usb-ids.json` (CP2102, CH340/CH341, FT232RL, ESP32-S3 Native USB, ATmega16U2)
    2. `error-patterns.json` (Brownout, Guru Meditation, WDT Reset, esptool timeout, I2C NACK, Missing Header)

## Track 4: Riset Tauri v2, Sidecar, & Monaco Editor
- **Target Output**: `docs/research/track-4-tauri-monaco.md`
- **Checklist**:
  1. Verifikasi konfigurasi `capabilities` Tauri v2 (`src-tauri/capabilities/default.json`) dan `tauri-plugin-shell` untuk menjalankan sidecar Python.
  2. Verifikasi bundling/konfigurasi Monaco Editor di Vite + React + TypeScript (web workers lokal tanpa CDN eksternal agar aplikasi 100% offline-capable).
  3. Pilih pustaka virtualized list (misal `@tanstack/react-virtual`) dan chart ringan real-time untuk 5–20 Hz telemetry stream tanpa memory leak.

---

## Gerbang Kelulusan Fase 0 (Sebelum Masuk Milestone 1)
Seluruh output Track 1–4 diaudit oleh **`micron-qa-hil-verifier`** dan dinyatakan `APPROVED` pada `docs/qa-reports/milestone-0.md`.
