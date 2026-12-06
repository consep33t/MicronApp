/**
 * micronApp ESP32 IoT Firmware Template — Unified Namespace MQTT + 2-Tier Offline Cache
 *
 * Role: micron-firmware-protocol
 * - Unified Namespace Topics:
 *     iot/{project_id}/{device_id}/telemetry
 *     iot/{project_id}/{device_id}/status (LWT: online / offline, retained)
 *     iot/{project_id}/{device_id}/cmd/{actuator}
 *     iot/{project_id}/{device_id}/ack
 * - 2-Tier Offline Cache: RAM Ring Buffer (short outage) + LittleFS FIFO queue (long outage)
 * - ZERO hardcoded production credentials (override via build_flags or secrets.h)
 */

#include <Arduino.h>
#include <WiFi.h>
#include <LittleFS.h>
#include <PubSubClient.h>
#include <ArduinoJson.h>

#ifndef WIFI_SSID
#define WIFI_SSID ""
#endif
#ifndef WIFI_PASSWORD
#define WIFI_PASSWORD ""
#endif
#ifndef MQTT_HOST
#define MQTT_HOST "127.0.0.1"
#endif
#ifndef MQTT_PORT
#define MQTT_PORT 1883
#endif
#ifndef PROJECT_ID
#define PROJECT_ID "demo"
#endif
#ifndef DEVICE_ID
#define DEVICE_ID "esp32-01"
#endif

static constexpr size_t kRamRingCapacity = 16;
static constexpr size_t kMaxPayloadLen = 192;
static constexpr const char* kSpillFile = "/offline_queue.ndjson";

static WiFiClient g_wifi_client;
static PubSubClient g_mqtt(g_wifi_client);

static char g_ram_ring[kRamRingCapacity][kMaxPayloadLen];
static size_t g_ring_head = 0;
static size_t g_ring_count = 0;
static uint32_t g_msg_seq = 0;
static uint32_t g_last_pub_ms = 0;

static void buildTopic(char* buf, size_t len, const char* suffix) {
    snprintf(buf, len, "iot/%s/%s/%s", PROJECT_ID, DEVICE_ID, suffix);
}

static void spillToLittleFs(const char* payload) {
    File f = LittleFS.open(kSpillFile, FILE_APPEND);
    if (!f) {
        return;
    }
    f.println(payload);
    f.close();
}

static void enqueueOffline(const char* payload) {
    if (g_ring_count < kRamRingCapacity) {
        size_t idx = (g_ring_head + g_ring_count) % kRamRingCapacity;
        strncpy(g_ram_ring[idx], payload, kMaxPayloadLen - 1);
        g_ram_ring[idx][kMaxPayloadLen - 1] = '\0';
        ++g_ring_count;
    } else {
        spillToLittleFs(payload);
    }
}

static void flushOfflineCache() {
    char topic[96];
    buildTopic(topic, sizeof(topic), "telemetry");

    while (g_ring_count > 0 && g_mqtt.connected()) {
        if (!g_mqtt.publish(topic, g_ram_ring[g_ring_head])) {
            return;
        }
        g_ring_head = (g_ring_head + 1) % kRamRingCapacity;
        --g_ring_count;
    }

    if (LittleFS.exists(kSpillFile) && g_mqtt.connected()) {
        File f = LittleFS.open(kSpillFile, FILE_READ);
        if (f) {
            bool all_sent = true;
            while (f.available() && g_mqtt.connected()) {
                String line = f.readStringUntil('\n');
                line.trim();
                if (line.length() > 0 && !g_mqtt.publish(topic, line.c_str())) {
                    all_sent = false;
                    break;
                }
            }
            f.close();
            if (all_sent) {
                LittleFS.remove(kSpillFile);
            }
        }
    }
}

static void onMqttMessage(char* topic, byte* payload, unsigned int length) {
    char ack_topic[96];
    buildTopic(ack_topic, sizeof(ack_topic), "ack");
    JsonDocument ack;
    ack["received_topic"] = topic;
    ack["bytes"] = length;
    ack["ts_ms"] = millis();
    char out[128];
    serializeJson(ack, out, sizeof(out));
    g_mqtt.publish(ack_topic, out);
}

static void ensureConnected() {
    if (WiFi.status() != WL_CONNECTED && strlen(WIFI_SSID) > 0) {
        WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
        return;
    }
    if (WiFi.status() == WL_CONNECTED && !g_mqtt.connected()) {
        char status_topic[96];
        buildTopic(status_topic, sizeof(status_topic), "status");
        if (g_mqtt.connect(DEVICE_ID, status_topic, 1, true, "offline")) {
            g_mqtt.publish(status_topic, "online", true);
            char cmd_topic[96];
            buildTopic(cmd_topic, sizeof(cmd_topic), "cmd/+");
            g_mqtt.subscribe(cmd_topic, 1);
            flushOfflineCache();
        }
    }
}

void setup() {
    Serial.begin(115200);
    LittleFS.begin(true);
    g_mqtt.setServer(MQTT_HOST, MQTT_PORT);
    g_mqtt.setCallback(onMqttMessage);
}

void loop() {
    ensureConnected();
    g_mqtt.loop();

    uint32_t now = millis();
    if (now - g_last_pub_ms >= 5000) {
        g_last_pub_ms = now;
        JsonDocument doc;
        doc["msg_id"] = ++g_msg_seq;
        doc["ts_ms"] = now;
        doc["free_heap"] = ESP.getFreeHeap();
        char payload[kMaxPayloadLen];
        serializeJson(doc, payload, sizeof(payload));

        char topic[96];
        buildTopic(topic, sizeof(topic), "telemetry");
        if (g_mqtt.connected()) {
            flushOfflineCache();
            if (!g_mqtt.publish(topic, payload)) {
                enqueueOffline(payload);
            }
        } else {
            enqueueOffline(payload);
        }
    }
}
