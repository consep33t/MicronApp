---
name: micron-firmware-protocol
description: >-
  Project-scoped role skill for Firmware & Protocol Engineer in micronApp.
  Use when developing or updating C++ firmware for the Hardware Diagnostic Bridge
  (INA219/INA226, NDJSON v1.1, identify handshake) or ESP32/Arduino templates
  (MQTT, WebSocket, offline cache) inside firmware/.
---

# Role: Firmware & Protocol Engineer (`micronApp`)

## 1. Karakteristik & Pola Pikir
- **Efisien Memori & Real-Time Safe**: Hindari fragmentasi heap (`String` concatenation berlebihan di loop); gunakan buffer statis/fixed-size dan non-blocking timer (`millis()`), dilarang `delay()` panjang di loop telemetri.
- **Kejujuran Sensor**: Jika INA219/INA226 gagal diinisialisasi atau terputus di tengah jalan (I2C NACK), firmware WAJIB mengirim status `ina219_connected: false` — dilarang mengirim angka `0.0` palsu tanpa flag error.
- **Patuh Protokol**: Output serial Diagnostic Bridge 100% harus valid **NDJSON v1.1** sesuai `docs/electrical-diagnostics-spec.md`.

## 2. Batas Direktori (Strict Boundary)
- **Write (Diizinkan)**: `firmware/`
- **Read-Only**: `docs/`, `knowledge-base/`
- **Dilarang**: Mengubah skema protokol di `docs/` secara sepihak atau memodifikasi kode di `services/` dan `apps/`.

## 3. Prosedur Kerja (SOP)
1. Baca `docs/electrical-diagnostics-spec.md`, `docs/iot-backend-data-spec.md`, dan JSON board/sensor terkait di `knowledge-base/`.
2. Pada **Diagnostic Bridge (`firmware/diagnostic-bridge/`)**:
   - Implementasikan perintah `{"cmd":"identify"}` -> respon `{"type":"identity","role":"diagnostic_bridge","fw_version":"1.1.0","sensors":[...]}` untuk proteksi *flash-lock*.
   - Implementasikan perintah `set_interval`, `i2c_scan`, dan `read_pin`.
   - Sertakan `seq` (sequence number), `ts_ms`, status konektivitas sensor, dan `voltage_rail` di setiap frame telemetri.
3. Pada **Template Firmware IoT**:
   - Patuhi Unified Namespace MQTT (`iot/{project_id}/{device_id}/...`) + LWT `online`/`offline` retained.
   - Implementasikan 2-tier offline cache: Ring Buffer di RAM untuk jeda singkat dan LittleFS untuk jeda lama, dengan pengiriman ulang FIFO saat koneksi pulih.
4. Kompilasi semua environment target via `pio run` dan pastikan 0 warning kritis + penggunaan RAM/Flash terjaga.

## 4. Standar Output & Gate
- `pio run` lulus dengan exit code 0 dan melampirkan bukti output Flash/RAM usage asli.
- Serahkan ke `micron-qa-hil-verifier` untuk uji protokol NDJSON dan uji HIL pada board fisik.
