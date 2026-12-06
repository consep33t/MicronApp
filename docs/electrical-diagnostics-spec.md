# Spesifikasi Diagnostic Bridge & Electrical Troubleshooting Engine (`micronApp`)

Agar AI Agent dapat membaca tegangan, arus, daya, dan status I/O secara nyata (bukan tebakan), sistem menggunakan perangkat keras **Diagnostic Bridge** dengan protokol framing deterministik.

---

## 1. Protokol Framing Serial — NDJSON v1.1 (Newline Delimited JSON)

- **Baudrate standar**: `115200` (opsional `921600` untuk sampling cepat).
- **Interval default**: `200ms` (5 Hz), dapat diubah via perintah kontrol.
- **Integritas Frame**: Setiap frame menyertakan `seq` (sequence counter monoton) agar engine dapat mendeteksi packet drop atau frame terpotong.

### A. Handshake Identitas (Wajib untuk Proteksi Flash-Lock)
**PC -> Bridge:**
```json
{ "cmd": "identify" }
```
**Bridge -> PC:**
```json
{
  "type": "identity",
  "role": "diagnostic_bridge",
  "protocol_version": "1.1",
  "fw_version": "1.1.0",
  "mcu": "ESP32-WROOM-32",
  "sensors": ["INA219"]
}
```
> **Aturan Flash-Lock**: Setiap port yang merespons `"role": "diagnostic_bridge"` otomatis ditandai terkunci dari `flash_firmware` agar AI tidak pernah menimpa firmware bridge secara tidak sengaja.

### B. Paket Telemetri (Bridge -> PC)
```json
{
  "type": "telemetry",
  "seq": 1042,
  "ts_ms": 14820,
  "voltage_rail": "5V",
  "power": {
    "sensor": "INA219",
    "connected": true,
    "bus_v": 4.92,
    "shunt_mv": 12.4,
    "current_ma": 124.0,
    "power_mw": 610.08
  },
  "gpio": {
    "D2": "HIGH",
    "D4": "LOW",
    "A0_mv": 1650
  },
  "i2c_scan": ["0x40", "0x3C"]
}
```
> **Kejujuran Sensor (Zero-Fake Telemetry)**: Jika sensor INA219/INA226 tidak merespons I2C (NACK/lepas), firmware **WAJIB** mengirim `"connected": false` dengan nilai `bus_v: null`, `current_ma: null`, `power_mw: null`. Engine menerjemahkannya menjadi status `SENSOR_DISCONNECTED` (atau `HARDWARE_NOT_CONNECTED` jika Bridge tidak terpasang).

### C. Format Perintah Kontrol (PC -> Bridge)
```json
{ "cmd": "identify" }
{ "cmd": "set_interval", "ms": 500 }
{ "cmd": "i2c_scan" }
{ "cmd": "read_pin", "pin": "GPIO32", "mode": "ADC" }
```

---

## 2. Electrical Safety Guardrail (`validate_wiring_plan`)

Sebelum kode atau skema wiring disetujui, engine menjalankan 7 pemeriksaan deterministik berbasis `knowledge-base/`:

1. **Level Logika Tegangan**: Blokir (`ELECTRICAL_HAZARD`) jika sinyal output `5V` dihubungkan langsung ke pin `3.3V`-only tanpa logic level shifter.
2. **Input-Only Pins**: Blokir jika pin *input-only* (misal ESP32 `GPIO34`, `GPIO35`, `GPIO36`, `GPIO39`) dipakai sebagai OUTPUT atau membutuhkan internal pull-up.
3. **Strapping Pins**: Peringatan keras / blokir jika pin boot strapping (misal ESP32 `GPIO0`, `GPIO2`, `GPIO5`, `GPIO12`, `GPIO15`) dipakai untuk komponen yang menarik logika saat boot.
4. **Konflik ADC2 + WiFi**: Peringatan/blokir pada ESP32 jika pin `ADC2` dipakai untuk pembacaan analog saat `wifi_enabled = true`.
5. **Total Current Budget**: Jumlahkan `typical_current_ma` & `peak_current_ma` seluruh sensor/aktuator + MCU; bandingkan terhadap `usb_current_limit_ma` dan kapasitas regulator on-board.
6. **Konflik Alamat I2C**: Deteksi jika 2 modul berbagi alamat I2C identik pada bus yang sama tanpa konfigurasi pin alamat alternatif (`A0`/`A1`) atau multiplexer (`TCA9548A`).
7. **Beban Induktif & Common GND**: Jika komponen bertipe induktif (relay, motor DC, solenoid, servo besar), wajibkan driver transistor/MOSFET, flyback diode, suplai terpisah, dan koneksi common `GND`.

---

## 3. Rule Engine Troubleshooting Otomatis (`diagnose_circuit`)

Engine menggabungkan **Log Serial Target + Telemetri Bridge + Wiring Plan + `knowledge-base/diagnostics/error-patterns.json`** secara deterministik sebelum AI menyimpulkan:

| Pola Terdeteksi | Indikator Data Nyata | Diagnosis & Rekomendasi Sistem |
| :--- | :--- | :--- |
| **Brownout / Kekurangan Daya** | `bus_v < 4.5V` (rail 5V) atau `< 3.0V` (rail 3.3V) + log serial memuat `Brownout detector was triggered`. | Suplai USB/regulator tidak kuat menanggung lonjakan arus (misal saat WiFi TX / Servo). Rekomendasikan catu daya eksternal + kapasitor decoupling 470uF–1000uF. |
| **Short Circuit / Overcurrent** | `current_ma` melonjak melewati batas aman USB/board (`>500mA`) tanpa beban aktuator berat. | Indikasi korsleting atau polaritas terbalik. Kirim peringatan `ELECTRICAL_HAZARD` segera dan instruksikan putus daya. |
| **I2C Bus Hang / Tidak Terdeteksi** | `i2c_scan` kosong padahal sensor I2C terdaftar di wiring plan. | Periksa SDA/SCL terbalik, kabel longgar, alamat I2C berbeda, atau kurang resistor pull-up 4.7k Ohm ke VCC logika. |
| **Pin Conflict / Strapping Error** | Target gagal boot/flash (`esptool` timeout / `invalid head of packet`) + wiring menggunakan `GPIO0`, `GPIO2`, `GPIO12`, atau `GPIO15`. | Pindahkan perangkat dari strapping pin ke pin `safe_general_use` sesuai `knowledge-base/boards/`. |
| **Guru Meditation / Watchdog Reset** | Log serial memuat `Guru Meditation Error` atau `Task watchdog got triggered`. | Analisis register/backtrace pada log serial; periksa blocking loop tanpa `yield()`/`vTaskDelay()` atau akses pointer null. |

---

## 4. Ekstensi Opsional: Logic Analyzer (`SignalCaptureProvider`)

Untuk fase lanjutan (pembacaan sinyal digital SPI/I2C/UART/PWM frekuensi tinggi), engine mendefinisikan interface abstrak `SignalCaptureProvider` dengan implementasi adapter untuk `sigrok-cli` (USB Logic Analyzer FX2LP) sehingga dapat ditambahkan tanpa mengubah arsitektur inti.
