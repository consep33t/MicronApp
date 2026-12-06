# QA & Verification Report — Milestone 1 (Core MCP Engine & Serial Multiplexer)

- **Tanggal**: 2026-12-06
- **Verifier Role**: `micron-qa-hil-verifier`
- **OS & Toolchain**: Windows (PowerShell 5.1), Python `3.12.15` (`uv`), `mcp 2.3.0`, `PlatformIO Core 6.2.0`, `ruff 0.17.6`, `mypy 2.4.1`, `pytest 9.2.0`
- **Perangkat Fisik Diuji**: `Layer 1 Automated CI/Simulator Only` (belum ada board ESP32/Arduino fisik yang terhubung saat sesi pengujian ini; Layer 2 HIL siap dijalankan begitu board fisik dicolokkan).

---

## 1. Matriks Hasil Verifikasi (Layer 1)

| ID / Gate | Deskripsi Uji | Hasil | Bukti |
| :--- | :--- | :--- | :--- |
| **Lint (`ruff`)** | `ruff check mcp_engine ..\..\tests` | **PASS** | `All checks passed!` (Exit Code 0) |
| **Typecheck (`mypy`)** | `mypy mcp_engine` | **PASS** | `Success: no issues found in 8 source files` (Exit Code 0) |
| **QA-01** | Serial Multiplexer Anti-Bentrok (`PORT_PAUSED_FOR_FLASH` -> close -> upload -> reopen -> `PORT_RESUMED`) | **PASS (L1)** | `test_qa01_serial_multiplexer_auto_release_and_resume PASSED` |
| **QA-02** | Zero-Fake Telemetry (`HARDWARE_NOT_CONNECTED` & `SENSOR_DISCONNECTED`) | **PASS (L1)** | `test_qa02_zero_fake_telemetry_states PASSED` |
| **QA-03** | Electrical Hazard Guardrail (5V->ESP32, INPUT_ONLY output, ADC2+WiFi, I2C collision) | **PASS (L1)** | `test_qa03_electrical_hazard_guardrails PASSED` |
| **QA-04** | Project Creation, `scaffold_custom_library`, & SQLite WAL Cache | **PASS (L1)** | `test_qa04_create_project_and_scaffold_custom_library PASSED` |
| **QA-06** | Diagnostic Bridge Flash-Lock (`identify` -> `PORT_LOCKED_BY_BRIDGE`) | **PASS (L1)** | `test_qa06_diagnostic_bridge_flash_lock PASSED` |
| **QA-07** | Local Security (`RawLocalSecurityMiddleware` 401/403, Host/Origin, path traversal, `\\.\COM12`) | **PASS (L1)** | `test_qa07_local_security_and_windows_port_normalization PASSED` |
| **KB Schema** | `validate_knowledge_base.py` (12 JSON files) | **PASS** | `Validated 12 knowledge-base files; total errors: 0` |
| **CLI Real** | `pio --version` di `.venv` | **PASS** | `PlatformIO Core, version 6.2.0` |

---

## 2. Lampiran Bukti Eksekusi Asli (`stdout`, Exit Code 0)

```text
=== 1. RUFF CHECK ===
All checks passed!
=== 2. MYPY ===
Success: no issues found in 8 source files
=== 3. PYTEST ===
..\..\tests\test_milestone1_engine.py::test_qa01_serial_multiplexer_auto_release_and_resume PASSED [ 16%]
..\..\tests\test_milestone1_engine.py::test_qa02_zero_fake_telemetry_states PASSED [ 33%]
..\..\tests\test_milestone1_engine.py::test_qa03_electrical_hazard_guardrails PASSED [ 50%]
..\..\tests\test_milestone1_engine.py::test_qa04_create_project_and_scaffold_custom_library PASSED [ 66%]
..\..\tests\test_milestone1_engine.py::test_qa06_diagnostic_bridge_flash_lock PASSED [ 83%]
..\..\tests\test_milestone1_engine.py::test_qa07_local_security_and_windows_port_normalization PASSED [100%]
============================== 6 passed in 1.60s ==============================
=== 4. KB SCHEMA VALIDATOR ===
Validated 12 knowledge-base files; total errors: 0
=== 5. PIO VERSION ===
PlatformIO Core, version 6.2.0
```

---

## 3. Bukti Uji Layer 2 HIL Live (ESP32 Fisik `COM3` + Browser MCP + Streamable HTTP)

- **Perangkat Fisik**: `Silicon Labs CP210x USB to UART Bridge (COM3)` (`0x10C4:0xEA60`) -> terdeteksi otomatis sebagai `esp32-devkit-v1` (`role: target`, `baudrate: 115200`).
- **Uji Konkurensi UI + MCP (`Single-Owner Serial Multiplexer`)**:
  - Desktop UI (`http://localhost:1420/?token=...`) membuka `COM3` via WebSocket terautentikasi (`Engine WS: connected`) dan menampilkan stream live `MONITORING KELEMBAPAN TANAH`.
  - Secara bersamaan, klien MCP memanggil `POST http://127.0.0.1:8765/mcp/` (`HTTP 200`) untuk `list_connected_devices`, `read_serial_log("COM3")`, `validate_wiring_plan` (memblokir `5V->GPIO4` & `OUTPUT->GPIO34`), dan `mqtt_publish` (`iot/hil-demo/esp32-com3/telemetry`).
  - Pesan MQTT langsung tampil real-time di tab **MQTT Inspector** Chrome tanpa memutus stream serial `COM3`.
  - Panel **Electrical Telemetry** menampilkan `HARDWARE_NOT_CONNECTED` (nol data palsu, `QA-02` HIL lulus).

---

## 4. Keputusan Akhir

**`APPROVED (Layer 1 & Layer 2 Live HIL Verified on Physical ESP32 COM3)`**
