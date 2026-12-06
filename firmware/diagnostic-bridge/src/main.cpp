/**
 * micronApp Hardware Diagnostic Bridge Firmware — NDJSON v1.1
 *
 * Role: micron-firmware-protocol
 * - Non-blocking millis() telemetry loop (default 200ms / 5 Hz)
 * - Fixed-size command line buffer (zero String heap fragmentation)
 * - Mandatory `identify` handshake for Diagnostic Bridge Flash-Lock
 * - Live Hardware Data Only: if INA219 is absent/NACK, emits `"connected": false` with null metrics
 */

#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_INA219.h>
#include <ArduinoJson.h>

static constexpr const char* kProtocolVersion = "1.1";
static constexpr const char* kFirmwareVersion = "1.1.0";
static constexpr uint8_t kIna219Addr = 0x40;
static constexpr size_t kCmdBufSize = 256;

static Adafruit_INA219 g_ina219(kIna219Addr);
static bool g_ina219_ready = false;
static uint32_t g_interval_ms = 200;
static uint32_t g_last_emit_ms = 0;
static uint32_t g_seq = 0;

static char g_cmd_buf[kCmdBufSize];
static size_t g_cmd_len = 0;

static bool probeI2cAddress(uint8_t addr) {
    Wire.beginTransmission(addr);
    return Wire.endTransmission() == 0;
}

static void emitIdentity() {
    JsonDocument doc;
    doc["type"] = "identity";
    doc["role"] = "diagnostic_bridge";
    doc["protocol_version"] = kProtocolVersion;
    doc["fw_version"] = kFirmwareVersion;
#if defined(ESP32)
    doc["mcu"] = "ESP32-WROOM-32";
#else
    doc["mcu"] = "ATmega328P";
#endif
    JsonArray sensors = doc["sensors"].to<JsonArray>();
    if (g_ina219_ready) {
        sensors.add("INA219");
    }
    serializeJson(doc, Serial);
    Serial.println();
}

static void emitI2cScan(JsonArray& out_arr) {
    for (uint8_t addr = 0x08; addr <= 0x77; ++addr) {
        if (probeI2cAddress(addr)) {
            char hex_str[5];
            snprintf(hex_str, sizeof(hex_str), "0x%02X", addr);
            out_arr.add(hex_str);
        }
    }
}

static void emitTelemetry() {
    bool connected = probeI2cAddress(kIna219Addr);
    if (connected && !g_ina219_ready) {
        g_ina219_ready = g_ina219.begin();
        connected = g_ina219_ready;
    } else if (!connected) {
        g_ina219_ready = false;
    }

    JsonDocument doc;
    doc["type"] = "telemetry";
    doc["seq"] = ++g_seq;
    doc["ts_ms"] = millis();
    doc["voltage_rail"] = "5V";

    JsonObject power = doc["power"].to<JsonObject>();
    power["sensor"] = "INA219";
    power["connected"] = connected;
    if (connected) {
        power["bus_v"] = g_ina219.getBusVoltage_V();
        power["shunt_mv"] = g_ina219.getShuntVoltage_mV();
        power["current_ma"] = g_ina219.getCurrent_mA();
        power["power_mw"] = g_ina219.getPower_mW();
    } else {
        power["bus_v"] = nullptr;
        power["shunt_mv"] = nullptr;
        power["current_ma"] = nullptr;
        power["power_mw"] = nullptr;
    }

    JsonObject gpio = doc["gpio"].to<JsonObject>();
#if defined(ESP32)
    gpio["A0_mv"] = analogReadMilliVolts(32);
#else
    gpio["A0_mv"] = (static_cast<long>(analogRead(A0)) * 5000L) / 1023L;
#endif

    JsonArray scan = doc["i2c_scan"].to<JsonArray>();
    if (connected) {
        scan.add("0x40");
    }

    serializeJson(doc, Serial);
    Serial.println();
}

static void handleCommandLine(const char* line) {
    JsonDocument req;
    DeserializationError err = deserializeJson(req, line);
    if (err) {
        return;
    }
    const char* cmd = req["cmd"] | "";
    if (strcmp(cmd, "identify") == 0) {
        emitIdentity();
    } else if (strcmp(cmd, "set_interval") == 0) {
        uint32_t ms = req["ms"] | 200;
        if (ms >= 50 && ms <= 10000) {
            g_interval_ms = ms;
        }
    } else if (strcmp(cmd, "i2c_scan") == 0) {
        JsonDocument resp;
        resp["type"] = "i2c_scan_result";
        JsonArray arr = resp["addresses"].to<JsonArray>();
        emitI2cScan(arr);
        serializeJson(resp, Serial);
        Serial.println();
    } else if (strcmp(cmd, "read_pin") == 0) {
        int pin_num = req["pin_num"] | -1;
        const char* mode = req["mode"] | "DIGITAL";
        JsonDocument resp;
        resp["type"] = "pin_read";
        resp["pin_num"] = pin_num;
        resp["mode"] = mode;
        if (pin_num >= 0) {
            if (strcmp(mode, "ADC") == 0) {
                resp["value"] = analogRead(pin_num);
            } else {
                pinMode(pin_num, INPUT);
                resp["value"] = digitalRead(pin_num) == HIGH ? "HIGH" : "LOW";
            }
        } else {
            resp["error"] = "INVALID_PIN";
        }
        serializeJson(resp, Serial);
        Serial.println();
    }
}

static void pollSerialCommands() {
    while (Serial.available() > 0) {
        char c = static_cast<char>(Serial.read());
        if (c == '\n' || c == '\r') {
            if (g_cmd_len > 0) {
                g_cmd_buf[g_cmd_len] = '\0';
                handleCommandLine(g_cmd_buf);
                g_cmd_len = 0;
            }
        } else if (g_cmd_len < kCmdBufSize - 1) {
            g_cmd_buf[g_cmd_len++] = c;
        }
    }
}

void setup() {
    Serial.begin(115200);
    Wire.begin();
    if (probeI2cAddress(kIna219Addr)) {
        g_ina219_ready = g_ina219.begin();
    }
    emitIdentity();
}

void loop() {
    pollSerialCommands();
    uint32_t now = millis();
    if (now - g_last_emit_ms >= g_interval_ms) {
        g_last_emit_ms = now;
        emitTelemetry();
    }
}
