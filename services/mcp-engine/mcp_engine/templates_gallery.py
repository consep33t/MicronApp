"""Compile-ready ESP32 & Arduino starter firmware templates for PlatformIO."""

from __future__ import annotations

import pathlib
import re
from typing import Any

from mcp_engine.config import resolve_sandboxed_path
from mcp_engine.lab_engine import install_micronlink_library

BOARD_PIO_MAP: dict[str, tuple[str, str]] = {
    "esp32-devkit-v1": ("espressif32", "esp32doit-devkit-v1"),
    "esp32-c3-supermini": ("espressif32", "esp32-c3-devkitm-1"),
    "esp32-s3-devkitc-1": ("espressif32", "esp32-s3-devkitc-1"),
    "esp32-c6-devkitc-1": ("espressif32", "esp32-c6-devkitc-1"),
    "arduino-uno-r3": ("atmelavr", "uno"),
    "arduino-mega-2560": ("atmelavr", "megaatmega2560"),
}

FIRMWARE_TEMPLATES: list[dict[str, Any]] = [
    {
        "id": "micronlink-telemetry",
        "name": "MicronLink Interactive Node",
        "description": (
            "Bidirectional Serial/Virtual-Pin node with V0 LED control, V1 real ADC1 "
            "telemetry, and live GPIO pin-state reporting for /controller and /topology."
        ),
        "boards": ["esp32-devkit-v1", "esp32-c3-supermini", "esp32-s3-devkitc-1"],
        "tags": ["MicronLink", "Virtual Pins", "ADC"],
        "include_micronlink": True,
        "main_cpp": """#include <Arduino.h>
#include <MicronLink.h>

static constexpr int kLedPin = 2;
static constexpr int kAdcPin = 32;
static unsigned long lastSampleMs = 0;

void onLedCommand(uint8_t vpin, const char* value) {
  (void)vpin;
  int state = atoi(value) ? HIGH : LOW;
  digitalWrite(kLedPin, state);
  MicronLink.reportPinState(kLedPin, "OUT", state == HIGH ? 1 : 0);
}

void setup() {
  Serial.begin(115200);
  delay(250);
  pinMode(kLedPin, OUTPUT);
  digitalWrite(kLedPin, LOW);
  MicronLink.begin("esp32-node-1", Serial);
  MicronLink.onVirtualPin(0, onLedCommand);
  MicronLink.reportPinState(kLedPin, "OUT", 0);
}

void loop() {
  MicronLink.loop();
  if (millis() - lastSampleMs >= 1000) {
    lastSampleMs = millis();
    int raw = analogRead(kAdcPin);
    float volts = (raw / 4095.0f) * 3.3f;
    MicronLink.virtualWrite(1, volts, "V");
  }
}
""",
    },
    {
        "id": "i2c-bus-scanner-diag",
        "name": "I2C Bus Scanner & Device Identifier",
        "description": (
            "Scans I2C addresses 0x08..0x77 at 100kHz and identifies common bench sensors "
            "(BME280, SSD1306, INA219/226, ADS1115, MPU6050, BH1750, AHT20, VL53L0X)."
        ),
        "boards": ["esp32-devkit-v1", "esp32-s3-devkitc-1", "arduino-uno-r3", "arduino-mega-2560"],
        "tags": ["I2C", "Diagnostics", "Sensors"],
        "include_micronlink": False,
        "main_cpp": """#include <Arduino.h>
#include <Wire.h>

static const char* guessSensorName(uint8_t addr) {
  switch (addr) {
    case 0x23: case 0x5C: return "BH1750 (Lux)";
    case 0x29: return "VL53L0X (ToF)";
    case 0x38: return "AHT20 (Temp/RH)";
    case 0x3C: case 0x3D: return "SSD1306 (OLED)";
    case 0x40: case 0x41: case 0x44: case 0x45: return "INA219/INA226";
    case 0x48: case 0x49: case 0x4A: case 0x4B: return "ADS1115 (16-bit ADC)";
    case 0x68: case 0x69: return "MPU6050 / DS3231";
    case 0x76: case 0x77: return "BME280 / BMP280";
    default: return "Unknown I2C device";
  }
}

void setup() {
  Serial.begin(115200);
  delay(300);
  Wire.begin();
  Wire.setClock(100000);
  Serial.println(F("[BOOT] micronApp I2C Bus Scanner Ready"));
}

void loop() {
  int found = 0;
  Serial.println(F("--- I2C Scan Start ---"));
  for (uint8_t addr = 0x08; addr <= 0x77; ++addr) {
    Wire.beginTransmission(addr);
    if (Wire.endTransmission() == 0) {
      ++found;
      Serial.print(F("FOUND 0x"));
      if (addr < 16) Serial.print('0');
      Serial.print(addr, HEX);
      Serial.print(F(" -> "));
      Serial.println(guessSensorName(addr));
    }
  }
  Serial.print(F("i2c_devices_found="));
  Serial.println(found);
  delay(3000);
}
""",
    },
    {
        "id": "esp32-deepsleep-node",
        "name": "ESP32 Deep-Sleep Battery Sensor",
        "description": (
            "Low-power RTC timer deep-sleep skeleton with persistent RTC boot counter, "
            "ADC1 reading, and clean UART flush prior to sleep."
        ),
        "boards": ["esp32-devkit-v1", "esp32-c3-supermini", "esp32-s3-devkitc-1"],
        "tags": ["Deep-Sleep", "Battery", "Low-Power"],
        "include_micronlink": False,
        "main_cpp": """#include <Arduino.h>
#include <esp_sleep.h>

RTC_DATA_ATTR static uint32_t bootCount = 0;
static constexpr uint64_t kSleepSeconds = 30ULL;
static constexpr int kSensePin = 32;

void setup() {
  Serial.begin(115200);
  delay(150);
  ++bootCount;

  int rawAdc = analogRead(kSensePin);
  float pinVoltage = (rawAdc / 4095.0f) * 3.3f;
  Serial.printf("boot_count=%lu adc_raw=%d sense_v=%.3f\\n",
                static_cast<unsigned long>(bootCount), rawAdc, pinVoltage);

  Serial.flush();
  esp_sleep_enable_timer_wakeup(kSleepSeconds * 1000000ULL);
  esp_deep_sleep_start();
}

void loop() {}
""",
    },
    {
        "id": "esp32-pwm-servo-controller",
        "name": "Serial PWM / Servo Command Node",
        "description": (
            "Accepts ASCII serial commands (ANGLE=0..180 or DUTY=0..255) to drive "
            "a 50Hz servo or PWM channel cleanly without blocking."
        ),
        "boards": ["esp32-devkit-v1", "esp32-s3-devkitc-1", "arduino-uno-r3"],
        "tags": ["PWM", "Servo", "Actuator"],
        "include_micronlink": False,
        "main_cpp": """#include <Arduino.h>

static constexpr int kPwmPin = 18;
static int targetAngle = 90;

static void emitServoPulse(int pin, int angleDeg) {
  int clamped = constrain(angleDeg, 0, 180);
  int pulseUs = map(clamped, 0, 180, 1000, 2000);
  digitalWrite(pin, HIGH);
  delayMicroseconds(pulseUs);
  digitalWrite(pin, LOW);
}

void setup() {
  Serial.begin(115200);
  pinMode(kPwmPin, OUTPUT);
  Serial.println(F("[BOOT] Send ANGLE=0..180 to command servo"));
}

void loop() {
  if (Serial.available()) {
    String line = Serial.readStringUntil('\\n');
    line.trim();
    if (line.startsWith("ANGLE=")) {
      targetAngle = constrain(line.substring(6).toInt(), 0, 180);
      Serial.print(F("servo_angle="));
      Serial.println(targetAngle);
    }
  }
  emitServoPulse(kPwmPin, targetAngle);
  delay(18);
}
""",
    },
    {
        "id": "esp32-wifi-sta-diag",
        "name": "ESP32 WiFi STA & RSSI Monitor (Secret-Safe)",
        "description": (
            "Secret-safe WiFi client using #ifndef placeholders (override via build_flags "
            "or local untracked header) with RSSI & IP telemetry."
        ),
        "boards": ["esp32-devkit-v1", "esp32-c3-supermini", "esp32-s3-devkitc-1"],
        "tags": ["WiFi", "Networking", "Telemetry"],
        "include_micronlink": False,
        "main_cpp": """#include <Arduino.h>
#include <WiFi.h>

#ifndef WIFI_SSID
#define WIFI_SSID "YOUR_WIFI_SSID"
#endif

#ifndef WIFI_PASS
#define WIFI_PASS "YOUR_WIFI_PASSWORD"
#endif

void setup() {
  Serial.begin(115200);
  delay(250);
  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  Serial.println(F("[WIFI] Connecting..."));
}

void loop() {
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print(F("wifi_rssi="));
    Serial.print(WiFi.RSSI());
    Serial.print(F(" ip="));
    Serial.println(WiFi.localIP());
  } else {
    Serial.println(F("wifi_status=DISCONNECTED"));
  }
  delay(2000);
}
""",
    },
]


def _make_pio_ini(board_id: str) -> str:
    platform, pio_board = BOARD_PIO_MAP.get(board_id, ("espressif32", "esp32doit-devkit-v1"))
    return (
        f"[env:{board_id}]\n"
        f"platform = {platform}\n"
        f"board = {pio_board}\n"
        f"framework = arduino\n"
        f"monitor_speed = 115200\n"
    )


def list_firmware_templates() -> list[dict[str, Any]]:
    """Return all built-in firmware starter templates."""
    return [
        {
            **tpl,
            "platformio_ini": _make_pio_ini(str(tpl["boards"][0])),
        }
        for tpl in FIRMWARE_TEMPLATES
    ]


def apply_firmware_template(
    workspace_root: pathlib.Path,
    template_id: str,
    project_name: str,
    board_id: str = "esp32-devkit-v1",
) -> dict[str, Any]:
    """Create or update a sandboxed workspace project from a built-in firmware template."""
    tpl = next((t for t in FIRMWARE_TEMPLATES if t["id"] == template_id), None)
    if tpl is None:
        return {"ok": False, "error": f"Unknown template_id: {template_id!r}"}

    raw_name = project_name.strip().replace("\\", "/")
    if not raw_name:
        return {"ok": False, "error": "project_name cannot be empty."}
    if raw_name.startswith("workspaces/"):
        rel_proj = raw_name
    else:
        safe_leaf = re.sub(r"[^A-Za-z0-9._-]+", "-", raw_name).strip("-")
        if not safe_leaf:
            return {"ok": False, "error": "Invalid project_name."}
        rel_proj = f"workspaces/{safe_leaf}"

    try:
        proj_dir = resolve_sandboxed_path(workspace_root, rel_proj)
    except (ValueError, PermissionError) as exc:
        return {"ok": False, "error": str(exc)}

    (proj_dir / "src").mkdir(parents=True, exist_ok=True)
    ini_content = _make_pio_ini(board_id.strip() or "esp32-devkit-v1")
    (proj_dir / "platformio.ini").write_text(ini_content, encoding="utf-8")
    (proj_dir / "src" / "main.cpp").write_text(str(tpl["main_cpp"]), encoding="utf-8")

    micronlink_installed = False
    if tpl.get("include_micronlink"):
        res_ml = install_micronlink_library(workspace_root, rel_proj)
        micronlink_installed = bool(res_ml.get("ok"))

    return {
        "ok": True,
        "template_id": template_id,
        "project_path": rel_proj,
        "board_id": board_id,
        "files_written": ["platformio.ini", "src/main.cpp"],
        "micronlink_installed": micronlink_installed,
    }
