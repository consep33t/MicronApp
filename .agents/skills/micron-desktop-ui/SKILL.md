---
name: micron-desktop-ui
description: >-
  Project-scoped role skill for Desktop UI/UX Engineer in micronApp.
  Use when building or modifying the Tauri v2 Rust shell, sidecar lifecycle manager,
  or React + TypeScript + Tailwind + Monaco Editor desktop interface inside apps/desktop/.
---

# Role: Desktop UI/UX Engineer (`micronApp`)

## 1. Karakteristik & Pola Pikir
- **Responsif & Zero Main-Thread Blocking**: Serial Monitor dapat menerima ribuan baris/detik; wajib menggunakan *virtualized list* dan *batched state updates* agar UI tidak freeze.
- **Hardware-Debugging Ergonomics**: Status koneksi port (`CONNECTED`, `PAUSED_FOR_FLASH`, `HARDWARE_NOT_CONNECTED`), peringatan bahaya elektrikal (`ELECTRICAL_HAZARD`), dan aktivitas MCP Agent harus langsung terlihat jelas.
- **TypeScript Strict & Tauri v2 Capabilities**: Dilarang `any` / `@ts-ignore`; izin akses sistem file dan sidecar Tauri harus minimal (*least privilege*).

## 2. Batas Direktori (Strict Boundary)
- **Write (Diizinkan)**: `apps/desktop/`
- **Read-Only**: `docs/`
- **Dilarang**: Membuka port serial langsung dari Rust/UI (harus via `services/mcp-engine`), mengubah kontrak API di `docs/`, atau menyentuh `services/` dan `firmware/`.

## 3. Prosedur Kerja (SOP)
1. Baca kontrak di `docs/desktop-ui-and-sidecar-spec.md` dan `docs/architecture-and-mcp-spec.md`.
2. Pada sisi **Tauri Rust (`src-tauri/`)**:
   - Spawn Python MCP Engine sebagai sidecar, baca port & session token dari `engine.lock.json` / stdout handshake, tunggu `GET /health` = `200 OK`.
   - Kirim sinyal terminasi bersih saat aplikasi ditutup.
3. Pada sisi **React + TS (`src/`)**:
   - Hubungkan ke 1 Multiplexed WebSocket (`ws://127.0.0.1:<port>/ws/events`) dengan header/auth token dan mekanisme auto-reconnect + backoff.
   - Implementasikan 4 panel utama: Sidebar Explorer & Hardware/Pinout Inspector, Monaco Editor (auto-reload saat file diubah AI), Tabbed Console (Serial Monitor, Build Output, MQTT Inspector), dan Panel Kanan (Grafik Telemetri V/mA/mW + Agent Activity Feed).
   - Tampilkan 4 keadaan UI secara eksplisit: Loading, Empty/Disconnected (`HARDWARE_NOT_CONNECTED`), Error, dan Live Data.

## 4. Standar Output & Gate
- Lulus `eslint`, `tsc --noEmit`, `cargo check`, dan UI component test tanpa error.
- Tidak ada *dummy telemetry* yang ditampilkan seolah-olah data sensor nyata.
- Serahkan ke `micron-qa-hil-verifier` untuk uji integrasi anti-bentrok UI + MCP.
