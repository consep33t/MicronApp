# Spesifikasi IoT Server, Data Cache & Skema Database (`micronApp`)

Dokumen ini menetapkan standar konektivitas IoT lokal, strategi *offline caching* 2 lapis, dan template skema database yang terpisah secara bersih antara **SQLite** dan **PostgreSQL/TimescaleDB**.

---

## 1. Standar Topik MQTT (Unified Namespace)

Semua template firmware dan broker lokal wajib mengikuti struktur topik standar agar mudah diinspeksi dan di-debug oleh AI:

- **Telemetri Sensor**: `iot/{project_id}/{device_id}/telemetry` (QoS 0 atau 1, payload JSON)
- **Status Perangkat (LWT)**: `iot/{project_id}/{device_id}/status` (`online` / `offline`, `Retained = true`, QoS 1)
- **Perintah Aktuator**: `iot/{project_id}/{device_id}/cmd/{actuator}` (QoS 1)
- **Ack / Respon Perintah**: `iot/{project_id}/{device_id}/ack` (QoS 1)

### Strategi Broker Lokal (Windows Zero-Friction)
- **Mode Default (`embedded`)**: Menggunakan broker MQTT embedded lokal yang dikelola langsung oleh `services/mcp-engine` sehingga pengujian end-to-end tetap berjalan meskipun user belum menginstal Mosquitto di Windows.
- **Mode Opsional (`mosquitto`)**: Menghubungkan ke instalasi Eclipse Mosquitto lokal (`mqtt_port = 1883`, `ws_port = 9001`) bila tersedia di sistem.

---

## 2. Mekanisme Data Cache (2 Lapisan)

### A. Lapisan Perangkat (MCU Offline Cache)
- Saat koneksi WiFi/MQTT terputus, firmware ESP32 menyimpan payload tertunda ke **Ring Buffer di RAM** (untuk gangguan singkat agar tidak mempercepat aus flash) dan melakukan *spillover* ke **LittleFS** (untuk gangguan jangka panjang).
- Saat koneksi pulih, firmware mengirim ulang data tertunda secara *batch* (FIFO) lengkap dengan timestamp relatif/epoch dan `msg_id` idempoten agar tidak terjadi duplikasi data di server.

### B. Lapisan Desktop / Server Lokal (SQLite WAL Mode)
`services/mcp-engine` menggunakan **SQLite dengan `PRAGMA journal_mode=WAL`** untuk:
1. Menyimpan riwayat log serial & telemetri elektrikal dengan retensi otomatis (default 7 hari / batas ukuran disk agar penyimpanan tidak penuh).
2. Cache hasil pencarian library PlatformIO (`library_cache`) agar pencarian berulang cepat dan tetap berfungsi saat offline.
3. Menampung payload MQTT lokal (`mqtt_outbox`) sebelum disinkronkan ke server produksi.

---

## 3. Template Skema Database Terpisah (Auto-Fix Kompatibilitas SQL)

### A. Template SQLite (`sqlite_schema.sql`)
```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    board_type TEXT NOT NULL,
    firmware_version TEXT,
    last_seen TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS telemetry_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    device_id TEXT NOT NULL,
    metric_name TEXT NOT NULL, -- contoh: 'temp_c', 'bus_voltage_v', 'current_ma'
    metric_value REAL NOT NULL,
    unit TEXT NOT NULL,
    recorded_at TEXT NOT NULL, -- ISO-8601 UTC
    FOREIGN KEY (device_id) REFERENCES devices(device_id)
);

CREATE INDEX IF NOT EXISTS idx_telemetry_device_time
    ON telemetry_logs(device_id, recorded_at DESC);

CREATE TABLE IF NOT EXISTS serial_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    port TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('rx', 'tx')),
    payload TEXT NOT NULL,
    recorded_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS library_cache (
    query_key TEXT PRIMARY KEY,
    response_json TEXT NOT NULL,
    cached_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS mqtt_outbox (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic TEXT NOT NULL,
    payload TEXT NOT NULL,
    qos INTEGER NOT NULL DEFAULT 1,
    synced INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
);
```

### B. Template PostgreSQL + TimescaleDB (`timescaledb_schema.sql`)
```sql
CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE IF NOT EXISTS devices (
    device_id TEXT PRIMARY KEY,
    board_type TEXT NOT NULL,
    firmware_version TEXT,
    last_seen TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- TimescaleDB mensyaratkan kolom partisi (recorded_at) menjadi bagian dari Primary Key
CREATE TABLE IF NOT EXISTS telemetry_logs (
    id BIGSERIAL NOT NULL,
    device_id TEXT NOT NULL REFERENCES devices(device_id),
    metric_name TEXT NOT NULL,
    metric_value DOUBLE PRECISION NOT NULL,
    unit TEXT NOT NULL,
    recorded_at TIMESTAMPTZ NOT NULL,
    PRIMARY KEY (id, recorded_at)
);

SELECT create_hypertable('telemetry_logs', 'recorded_at', if_not_exists => TRUE);

CREATE INDEX IF NOT EXISTS idx_ts_telemetry_device_time
    ON telemetry_logs(device_id, recorded_at DESC);
```
