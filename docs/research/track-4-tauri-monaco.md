# Track 4 Research Report: Tauri v2 Sidecar & Offline Monaco Editor

**Tanggal Verifikasi**: 2026-12-06  
**Role**: `micron-phase0-researcher`  
**Metode**: Verifikasi web dokumentasi resmi Tauri v2 & Vite/Monaco Editor

---

## 1. Tauri v2 Sidecar di Windows (`tauri-plugin-shell`)

Berdasarkan dokumentasi resmi Tauri v2 (`tauri.app`):
1. **`tauri.conf.json`**:
   ```json
   {
     "bundle": {
       "externalBin": ["binaries/micron-engine"]
     }
   }
   ```
2. **Konvensi Nama Target Triple Windows**:
   - File binary WAJIB diletakkan di `apps/desktop/src-tauri/binaries/micron-engine-x86_64-pc-windows-msvc.exe`.
   - Saat `tauri build`, Tauri otomatis membuang suffix target triple menjadi `micron-engine.exe`.
3. **Capabilities Tauri v2 (`src-tauri/capabilities/default.json`)**:
   - Izin `shell:allow-execute` wajib mendeklarasikan `"sidecar": true` dan `"name": "binaries/micron-engine"`.
   - Sebaiknya `args` dibatasi secara eksplisit (misal `["--parent-pid", ...]` atau regex aman), bukan `args: true` bebas, demi prinsip *least privilege*.
4. **Spawning di Rust**:
   - Panggil `app.shell().sidecar("micron-engine")` dari `tauri_plugin_shell::ShellExt`, teruskan `--parent-pid` agar Parent PID Watchdog di Python aktif mencegah zombie process.

---

## 2. Monaco Editor 100% Offline di Vite + React + TypeScript

1. Gunakan paket `monaco-editor` + `@monaco-editor/react`.
2. Konfigurasikan `loader.config({ monaco })` agar `@monaco-editor/react` **tidak** pernah mencoba mengunduh aset dari CDN eksternal (`cdn.jsdelivr.net`).
3. Bundel web workers secara lokal menggunakan sintaks native Vite `?worker`:
   - `editor.worker?worker`, `json.worker?worker`, `ts.worker?worker`
   - Tetapkan `self.MonacoEnvironment.getWorker` sebelum komponen `<Editor />` dirender.
4. Untuk Serial Monitor berkecepatan tinggi (ribuan baris/detik), gunakan *virtualized list* (`@tanstack/react-virtual`) + ring-buffer maksimal 10.000 baris di memory UI dengan batched update per animation frame (`requestAnimationFrame`).
