---
trigger: always_on
description: Wajib mengaktifkan project-scoped custom role skill micronApp sebelum bekerja dan skill uji micron-qa-hil-verifier untuk setiap verifikasi.
---

# Mandatory Role Skill Routing (`micronApp`)

Aturan ini berlaku **khusus** untuk workspace `micronApp`:

1. **Identifikasi Role Sebelum Bertindak**: Sebelum mengubah kode, dokumen, skema, atau firmware, tentukan role yang sesuai dan baca file `SKILL.md` miliknya di `.agents/skills/`:
   - Arsitektur, kontrak API/MCP/WS, JSON Schema -> `.agents/skills/micron-system-architect/SKILL.md`
   - Riset Fase 0, pengumpulan datasheet, eksperimen CLI -> `.agents/skills/micron-phase0-researcher/SKILL.md`
   - Backend Python MCP, Serial Multiplexer, CLI Wrapper, MQTT/SQLite -> `.agents/skills/micron-mcp-backend/SKILL.md`
   - Aplikasi Desktop Tauri v2, React/TS, Monaco Editor, Telemetry UI -> `.agents/skills/micron-desktop-ui/SKILL.md`
   - Firmware C++ ESP32/Arduino, Diagnostic Bridge NDJSON -> `.agents/skills/micron-firmware-protocol/SKILL.md`
   - Pengujian, validasi DoD, audit HIL, laporan QA -> `.agents/skills/micron-qa-hil-verifier/SKILL.md`
2. **Gerbang Uji Wajib**: Dilarang mengklaim tugas/milestone selesai tanpa menjalankan protokol di `.agents/skills/micron-qa-hil-verifier/SKILL.md` dan melampirkan bukti output eksekusi asli.
3. **Batas Direktori Ketat**: Patuhi tabel direktori Write/Read-Only di `AGENTS.md`. Jangan mengedit file di luar scope role aktif.
4. **Anti-Tebak & Wajib Cari Web/Browser**: Jika data spesifikasi hardware, API SDK, atau dokumentasi kurang/meragukan, **DILARANG menebak** — wajib gunakan pencarian web atau browser untuk memverifikasi langsung ke sumber primer resmi sebelum melanjutkan.
