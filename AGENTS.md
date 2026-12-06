# AGENTS.md — Konstitusi Pengembangan `micronApp` (AI IoT Desktop IDE)

Dokumen ini adalah konstitusi mengikat untuk seluruh AI Agent (`agy`, Claude Code, Codex, atau agen lainnya) yang bekerja di repositori `micronApp`.

---

## 1. Aturan Routing Custom Role Skills (WAJIB)

Proyek ini memiliki **6 Custom Role Skills** yang disimpan secara eksklusif di `.agents/skills/` (hanya berlaku untuk proyek `micronApp`).

1. **Wajib Aktivasi Role Skill**: Sebelum membaca mendalam, merencanakan, atau mengubah file apa pun, agen **WAJIB** mengidentifikasi role yang sesuai dengan tugas dan membaca `.agents/skills/<skill-name>/SKILL.md` terlebih dahulu.
2. **Wajib Skill Uji Khusus**: Setiap aktivitas pengujian, audit kualitas, validasi Definition of Done (DoD), atau persetujuan milestone **WAJIB** menggunakan skill `.agents/skills/micron-qa-hil-verifier/SKILL.md`.
3. **Pemisahan Karakteristik**: Agen wajib mengikuti gaya kerja, checklist, dan batasan direktori yang ditetapkan di masing-masing `SKILL.md`.

---

## 2. Arsitektur Role & Batas Direktori (Strict Scope)

| Role Agent | Custom Skill (`.agents/skills/`) | Direktori Write (Diizinkan) | Direktori Read-Only | Tanggung Jawab Utama |
| :--- | :--- | :--- | :--- | :--- |
| **1. System & Hardware Architect** | `micron-system-architect` | `docs/`, `knowledge-base/schemas/` | Seluruh repo | Merancang kontrak API/MCP/WebSocket, JSON Schema, batas keselamatan elektrikal, dan keputusan arsitektur. |
| **2. Phase 0 Data & Hardware Researcher** | `micron-phase0-researcher` | `docs/research/`, `knowledge-base/boards/`, `knowledge-base/components/`, `knowledge-base/diagnostics/` | Seluruh repo | Melakukan riset sumber primer (MCP SDK, CLI Windows, datasheet resmi), mengisi JSON Knowledge Base lengkap dengan `provenance`, dan validasi schema. |
| **3. MCP & CLI Backend Engineer** | `micron-mcp-backend` | `services/mcp-engine/` | `docs/`, `knowledge-base/` | Membangun FastMCP server (`/mcp`), `stdio` Thin Proxy, Serial Multiplexer anti-bentrok Windows, CLI wrapper (`shell=False`), SQLite WAL cache, MQTT/WS, dan Rule Engine. |
| **4. Desktop UI/UX Engineer** | `micron-desktop-ui` | `apps/desktop/` | `docs/` | Membangun aplikasi Tauri v2 (Rust sidecar lifecycle + capabilities) dan React + TypeScript + Tailwind + Monaco Editor + Telemetry UI. |
| **5. Firmware & Protocol Engineer** | `micron-firmware-protocol` | `firmware/` | `docs/`, `knowledge-base/` | Membangun firmware C++ Diagnostic Bridge (INA219/INA226 + NDJSON v1.1 + `identify` handshake) dan template firmware ESP32/Arduino (MQTT, WebSocket, offline cache). |
| **6. QA & HIL Verifier** | `micron-qa-hil-verifier` | `tests/`, `docs/qa-reports/` | Seluruh repo | Menjalankan uji 2 lapis (Layer 1 CI/Simulator & Layer 2 HIL Fisik `QA-01`..`QA-08`), memverifikasi log eksekusi asli, dan menerbitkan keputusan `APPROVED` / `REJECTED`. |

> **Aturan Isolasi (Strict Boundary):** Agent **DILARANG** memodifikasi file di luar direktori *Write* miliknya. Jika membutuhkan perubahan kontrak API/MCP atau skema data, hentikan pekerjaan dan serahkan perubahan kontrak tersebut ke Role **System & Hardware Architect** terlebih dahulu.

---

## 3. Aturan Anti-Halusinasi, Keamanan, & Verifikasi Real (WAJIB)

1. **No Proof, No Pass (Larangan Klaim Tanpa Log Eksekusi)**
   - Agent **DILARANG** menyatakan kompilasi berhasil, tes lulus, library terinstal, atau fitur berjalan tanpa menyertakan output `stdout`/`stderr` asli dan exit code dari eksekusi perintah nyata (`pio run`, `pytest`, `ruff`, `mypy`, `npm run lint`, `tsc`, `cargo check`).
2. **Zero-Fake Telemetry (Kejujuran Data Hardware)**
   - Agent **DILARANG KERAS** mengarang, menebak, atau menyisipkan *mock/dummy* data tegangan (V), arus (mA), daya (mW), atau status pin di jalur kode produksi (`services/`, `apps/`, `firmware/`).
   - Jika sensor atau Diagnostic Bridge tidak terhubung, sistem **WAJIB** mengembalikan status eksplisit `HARDWARE_NOT_CONNECTED` atau `DATA_UNAVAILABLE`.
   - *Pengecualian Terkontrol untuk CI*: Virtual serial / protocol simulator **HANYA** diizinkan di dalam `tests/fixtures/` untuk pengujian otomatis Layer 1, dan tidak boleh pernah diimpor oleh kode produksi.
3. **Zero-Guessing Pinout, Provenance Wajib, & Web/Browser Grounding**
   - Sebelum merekomendasikan wiring, alokasi port/pin, atau menulis kode pinout, Agent **WAJIB** membaca file JSON di `knowledge-base/boards/` dan `knowledge-base/components/`.
   - Setiap file JSON di `knowledge-base/` **WAJIB** lulus validasi `knowledge-base/schemas/*.json` dan memiliki blok `provenance` (`source_url`, `datasheet_rev`, `verified_date`).
   - **Wajib Cari di Web/Browser Saat Data Kurang atau Ragu**: Jika data hardware, spesifikasi datasheet, API SDK (MCP/Tauri/PlatformIO), atau perilaku library belum ada, kurang lengkap, atau meragukan, Agent **DILARANG KERAS menebak dari memori**. Agent **WAJIB** menggunakan pencarian web (`search_web`) atau browser untuk memverifikasi langsung ke sumber primer resmi (datasheet pabrikan/dokumentasi resmi) sebelum mengambil keputusan atau menulis data.
   - Jika sumber resmi tetap tidak ditemukan, Agent **WAJIB** berhenti dan melaporkan ke user.
4. **Circuit Breaker (Batas Percobaan Error)**
   - Jika error kompilasi, koneksi serial, atau bug gagal diselesaikan dalam **3 kali percobaan**, Agent **WAJIB** berhenti mencoba secara acak.
   - Agent harus menyusun laporan singkat berisi: (a) Log error asli (`stdout`/`stderr`), (b) Hipotesis akar masalah, dan (c) Opsi solusi untuk diputuskan oleh user.
5. **Keamanan Elektrikal & Proteksi Flash-Lock**
   - Setiap rekomendasi rangkaian **WAJIB** memvalidasi: (a) kecocokan level logika (3.3V vs 5V), (b) larangan output pada pin *input-only*, (c) bahaya *strapping pins* ESP32, (d) konflik ADC2 + WiFi, (e) total *current budget* vs batas suplai USB/regulator, (f) konflik alamat I2C, dan (g) proteksi beban induktif (flyback diode + driver) & common GND.
   - `flash_firmware` **WAJIB** menolak mem-flash port yang teridentifikasi sebagai `diagnostic_bridge` melalui protokol `identify` handshake (kecuali konfirmasi eksplisit user).
6. **Keamanan Server Lokal & Anti-Injection**
   - Server HTTP/WebSocket lokal **WAJIB** hanya bind ke `127.0.0.1`, memerlukan `Authorization: Bearer <session_token>`, serta memvalidasi header `Host` dan `Origin`.
   - Seluruh eksekusi CLI (`pio`, `esptool`, `arduino-cli`) **WAJIB** menggunakan `subprocess` dengan `shell=False` dan argumen list, serta path workspace yang ter-sandbox.

---

## 4. Definition of Done (DoD) Global

Sebuah task, fitur, atau milestone hanya boleh ditandai **SELESAI** jika seluruh syarat berikut terpenuhi dan diverifikasi oleh role `micron-qa-hil-verifier`:

- [ ] Kode lulus linter & type-check tanpa error (`ruff check`, `mypy` untuk Python; `eslint`, `tsc --noEmit` untuk TypeScript; `cargo check` untuk Rust; `pio run` untuk C++).
- [ ] Seluruh unit test dan integration test berjalan dan lulus dengan bukti log asli.
- [ ] Tidak ada *hardcoded credentials*, *hardcoded COM port*, atau *dummy/mock telemetry* di jalur produksi.
- [ ] Perubahan kontrak API/MCP/WebSocket atau skema JSON telah disinkronkan ke `docs/` dan `knowledge-base/schemas/`.
- [ ] Untuk penutupan Milestone, laporan QA resmi tersedia di `docs/qa-reports/milestone-X.md` dengan status akhir `APPROVED`.
