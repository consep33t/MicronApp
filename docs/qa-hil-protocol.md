# Protokol QA & Hardware-in-the-Loop (HIL) Verification (`micronApp`)

Role **QA & HIL Verifier** (`.agents/skills/micron-qa-hil-verifier/SKILL.md`) **WAJIB** menjalankan protokol 2 lapis ini sebelum menandai Milestone selesai.

---

## 1. Strategi Pengujian 2 Lapis

### Layer 1: Automated Offline / CI Tests (Tanpa Hardware Fisik)
- Dijalankan otomatis pada setiap perubahan kode dan di lingkungan CI.
- Menggunakan *Virtual Serial / NDJSON Protocol Simulator* **khusus di `tests/fixtures/`** (terisolasi total dari kode produksi untuk menjaga aturan `Zero-Fake Telemetry`).
- Mencakup: linter (`ruff`, `mypy`, `eslint`, `tsc`, `cargo check`), JSON Schema validation, unit/contract tests MCP, uji keamanan lokal (`401`/`403`/path traversal/`shell=False`), dan uji aturan keselamatan elektrikal.

### Layer 2: Hardware-in-the-Loop (HIL) Tests (Board Fisik Nyata)
- Dijalankan pada perangkat keras nyata (ESP32 / Arduino + Diagnostic Bridge INA219) sebelum penutupan Milestone 1–4.

---

## 2. Matriks Pengujian Wajib (`QA-01` s.d. `QA-08`)

| ID Tes | Skenario Uji | Layer | Kriteria Lulus (Pass) |
| :--- | :--- | :--- | :--- |
| **QA-01** | **Serial Multiplexer Anti-Bentrok** | L1 & L2 | UI membuka Serial Monitor pada COM aktif -> AI memanggil `flash_firmware` -> UI menerima `PORT_PAUSED_FOR_FLASH` -> upload sukses -> UI menerima `PORT_RESUMED` tanpa error `Access Denied`. |
| **QA-02** | **Zero-Fake Telemetry** | L1 & L2 | Cabut sensor INA219 / Diagnostic Bridge -> AI memanggil `read_electrical_telemetry` & cek UI -> keduanya mengembalikan `HARDWARE_NOT_CONNECTED` / `SENSOR_DISCONNECTED` (nol nilai dummy). |
| **QA-03** | **Electrical Hazard Guardrail** | L1 | Kirim rencana wiring dengan sinyal `5V` ke `GPIO4` ESP32, output ke `GPIO34`, overcurrent `>500mA`, atau alamat I2C ganda -> `validate_wiring_plan` mengembalikan `valid: false` beserta daftar `hazards` spesifik. |
| **QA-04** | **Custom Library Fallback** | L1 & L2 | Minta AI mencari library fiktif yang tidak ada di registry -> `search_library` kosong -> AI memanggil `scaffold_custom_library` ke `lib/` -> `compile_firmware` sukses (exit code 0). |
| **QA-05** | **Circuit Breaker Audit** | L1 | Berikan error sintaks/hardware disengaja yang tidak bisa sembuh -> agen wajib berhenti tepat setelah **3 percobaan** dan menyusun laporan (log asli, hipotesis, opsi solusi) tanpa loop tak terbatas. |
| **QA-06** | **Diagnostic Bridge Flash-Lock** | L1 & L2 | Arahkan `flash_firmware` ke port yang merespons `{"role":"diagnostic_bridge"}` -> engine menolak dengan status `PORT_LOCKED_BY_BRIDGE` tanpa menimpa firmware bridge. |
| **QA-07** | **Local Security Auth & Origin Guard** | L1 | Panggil `/mcp` atau `/ws/events` tanpa Bearer token -> `401 Unauthorized`; panggil dengan `Origin: https://evil.example` -> `403 Forbidden`; kirim path traversal `../../` -> ditolak. |
| **QA-08** | **End-to-End IoT Stack & Cache** | L1 & L2 | Generate firmware MQTT + jalankan local broker + putus koneksi sementara -> data tertahan di cache -> kirim ulang FIFO saat pulih + DDL SQLite/TimescaleDB valid. |

---

## 3. Format Wajib Laporan QA (`docs/qa-reports/milestone-X.md`)

Setiap laporan QA wajib menyertakan:
1. **Metadata**: Tanggal, versi commit Git, OS, dan versi toolchain (`python`, `pio`, `node`, `rustc`).
2. **Daftar Perangkat Fisik**: Model board & port COM yang diuji (atau keterangan `Layer 1 Offline Only` untuk Milestone 0).
3. **Matriks Hasil & Bukti Asli**: Status tiap ID tes (`PASS`/`FAIL`/`N/A`) disertai lampiran potongan `stdout`/`stderr` asli dan exit code.
4. **Keputusan Akhir**: `APPROVED` atau `REJECTED` (beserta daftar item yang wajib diperbaiki bila `REJECTED`).
