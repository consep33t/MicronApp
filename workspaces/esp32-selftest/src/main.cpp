/**
 * micronApp ESP32 Onboard Self-Test + Alternating Blue/Red LED Blink
 *
 * HARDWARE NOTE (ESP32 DevKit V1 / ESP32-D0WD-V3):
 * - Onboard BLUE LED is wired to GPIO2 (programmable).
 * - Onboard RED LED is the PWR indicator wired directly to 3.3V (NOT GPIO-controllable).
 * - GPIO4 is configured as RED_EXT_LED so connecting an external Red LED (+ 220-330 Ohm
 *   resistor to GND) blinks alternatingly with the onboard Blue LED (GPIO2) every 500ms.
 */

#include <Arduino.h>
#include <Preferences.h>
#include <WiFi.h>

static constexpr int kBlueLedPin = 2;    // Onboard Blue LED on ESP32 DevKit V1
static constexpr int kRedExtLedPin = 4;  // Safe GPIO4 for optional external Red LED
static constexpr int kAdc1Pin = 32;      // WiFi-safe ADC1

static Preferences g_prefs;
static uint32_t g_boot_count = 0;
static bool g_blink_mode = true;
static bool g_blue_on = false;
static uint32_t g_last_blink_ms = 0;
static uint32_t g_last_status_ms = 0;
static char g_cmd_buf[128];
static size_t g_cmd_len = 0;

static void applyLedStates(bool blue_on, bool red_on) {
    g_blue_on = blue_on;
    digitalWrite(kBlueLedPin, blue_on ? HIGH : LOW);
    digitalWrite(kRedExtLedPin, red_on ? HIGH : LOW);
}

static void printStatus() {
    uint32_t adc_mv = analogReadMilliVolts(kAdc1Pin);
    Serial.printf(
        "[STATUS] boot=%lu heap=%lu mode=%s blue_gpio2=%s red_ext_gpio4=%s adc1_mv=%lu uptime_ms=%lu\n",
        static_cast<unsigned long>(g_boot_count),
        static_cast<unsigned long>(ESP.getFreeHeap()),
        g_blink_mode ? "BLINK_ALT" : "MANUAL",
        g_blue_on ? "ON" : "OFF",
        (g_blink_mode && !g_blue_on) ? "ON" : "OFF",
        static_cast<unsigned long>(adc_mv),
        static_cast<unsigned long>(millis())
    );
}

static void handleCommand(const char* cmd) {
    if (strcmp(cmd, "ping") == 0) {
        Serial.println("[CMD] PONG");
    } else if (strcmp(cmd, "status") == 0) {
        printStatus();
    } else if (strcmp(cmd, "blink on") == 0) {
        g_blink_mode = true;
        Serial.println("[CMD] BLINK_ALT=ON (BLUE GPIO2 <-> RED_EXT GPIO4 @ 500ms)");
    } else if (strcmp(cmd, "blink off") == 0) {
        g_blink_mode = false;
        applyLedStates(false, false);
        Serial.println("[CMD] BLINK_ALT=OFF");
    } else if (strcmp(cmd, "led on") == 0) {
        g_blink_mode = false;
        applyLedStates(true, false);
        Serial.println("[CMD] BLUE_GPIO2=ON RED_EXT_GPIO4=OFF");
    } else if (strcmp(cmd, "led off") == 0) {
        g_blink_mode = false;
        applyLedStates(false, false);
        Serial.println("[CMD] BLUE_GPIO2=OFF RED_EXT_GPIO4=OFF");
    } else {
        Serial.printf("[CMD] UNKNOWN:%s\n", cmd);
    }
}

void setup() {
    Serial.begin(115200);
    delay(300);

    pinMode(kBlueLedPin, OUTPUT);
    pinMode(kRedExtLedPin, OUTPUT);

    g_prefs.begin("micron-test", false);
    g_boot_count = g_prefs.getUInt("boots", 0) + 1;
    g_prefs.putUInt("boots", g_boot_count);
    g_prefs.end();

    Serial.println("===================================================");
    Serial.println("  micronApp ESP32 ALTERNATING LED BLINK SELF-TEST");
    Serial.println("===================================================");
    Serial.printf(
        "[CHIP] model=%s rev=%d cores=%d cpu_mhz=%lu flash_mb=%lu\n",
        ESP.getChipModel(),
        ESP.getChipRevision(),
        ESP.getChipCores(),
        static_cast<unsigned long>(ESP.getCpuFreqMHz()),
        static_cast<unsigned long>(ESP.getFlashChipSize() / (1024 * 1024))
    );
    Serial.println("[HW_NOTE] DevKit V1 onboard RED LED = 3.3V PWR (non-GPIO); BLUE LED = GPIO2; RED_EXT = GPIO4");
    Serial.println("[READY] Commands: blink on | blink off | led on | led off | status | ping");
    printStatus();
}

void loop() {
    while (Serial.available() > 0) {
        char c = static_cast<char>(Serial.read());
        if (c == '\n' || c == '\r') {
            if (g_cmd_len > 0) {
                g_cmd_buf[g_cmd_len] = '\0';
                handleCommand(g_cmd_buf);
                g_cmd_len = 0;
            }
        } else if (g_cmd_len < sizeof(g_cmd_buf) - 1) {
            g_cmd_buf[g_cmd_len++] = c;
        }
    }

    uint32_t now = millis();
    if (g_blink_mode && now - g_last_blink_ms >= 500) {
        g_last_blink_ms = now;
        bool next_blue = !g_blue_on;
        applyLedStates(next_blue, !next_blue);
    }

    if (now - g_last_status_ms >= 2000) {
        g_last_status_ms = now;
        printStatus();
    }
}
