# Track 2 Research Report: Probe Toolchain Lokal & Serial Windows

**Tanggal Verifikasi**: 2026-12-06  
**Role**: `micron-phase0-researcher`  
**Metode**: Eksekusi perintah nyata di Windows PowerShell 5.1

---

## 1. Hasil Probe Toolchain Lokal (Output Asli)

```text
[MISSING] py
[FOUND] python -> %LOCALAPPDATA%\Microsoft\WindowsApps\python.exe (Windows Store stub - os error 1920)
[FOUND] uv -> %LOCALAPPDATA%\Microsoft\WinGet\Links\uv.exe (uv 0.13.5)
[MISSING] pio
[MISSING] arduino-cli
[MISSING] esptool
[FOUND] node -> C:\Program Files\nodejs\node.exe (v24.21.0)
[FOUND] npm -> C:\Program Files\nodejs\npm.ps1 (11.19.0)
[MISSING] pnpm
[MISSING] rustc
[MISSING] cargo
[MISSING] mosquitto
```

### Python Terinstal via `uv` (`uv python list --only-installed`)
```text
cpython-3.14.7-windows-x86_64-none     %APPDATA%\uv\python\cpython-3.14-windows-x86_64-none\python.exe
cpython-3.12.15-windows-x86_64-none    %APPDATA%\uv\python\cpython-3.12-windows-x86_64-none\python.exe
```

### Port Serial Aktif Saat Probe (`HKLM:\HARDWARE\DEVICEMAP\SERIALCOMM`)
```text
No active COM ports in SERIALCOMM registry
```
*(Tidak ada board fisik ESP32/Arduino yang tercolok saat probe dijalankan — normal untuk tahap Fase 0).*

---

## 2. Daftar Pra-Syarat Instalasi Sebelum Masuk Milestone 1 & 2

| Toolchain | Status Saat Ini | Kebutuhan Milestone | Catatan Eksekusi Windows |
| :--- | :--- | :--- | :--- |
| **Python 3.12 + `uv`** | **SIAP** (`uv 0.13.5`, Python `3.12.15`) | Milestone 1 | Gunakan `uv venv --python 3.12` di `services/mcp-engine/` (hindari stub `WindowsApps\python.exe`). |
| **PlatformIO Core (`pio`)** | **BELUM TERPASANG** | Milestone 1 (Wajib) | Dapat diinstal terisolasi via `uv tool install platformio` atau di dalam `.venv` backend (`platformio` + `pyserial` + `esptool`). |
| **Node.js & npm** | **SIAP** (`v24.21.0` / `11.19.0`) | Milestone 2 | Siap untuk React + TypeScript + Vite + Monaco Editor. |
| **Rust (`rustc` / `cargo`)** | **BELUM TERPASANG** | Milestone 2 (Wajib) | Diperlukan untuk kompilasi Tauri v2 (`rustup-init` + MSVC Build Tools). |
| **Mosquitto** | **BELUM TERPASANG** | Milestone 4 (Opsional) | Tidak memblokir karena Milestone 4 mendukung mode `embedded` MQTT broker pure-Python. |

---

## 3. Strategi Runtime Windows untuk `services/mcp-engine`
- Saat pengembangan: gunakan `.venv` yang dibuat `uv` (`--python 3.12`) berisi `mcp`, `fastapi`, `uvicorn`, `pyserial`, `platformio`, `pydantic`, `jsonschema`, `pytest`, `ruff`, `mypy`.
- Saat distribusi Tauri: sidecar binary `micron-engine-x86_64-pc-windows-msvc.exe` (dibuild dengan PyInstaller/Nuitka atau launcher binary menuju managed venv) sehingga tidak bergantung pada `PATH` Windows user.
