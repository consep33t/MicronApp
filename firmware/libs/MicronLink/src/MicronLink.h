#pragma once
#include <Arduino.h>

#ifndef MICRONLINK_MAX_VPINS
#define MICRONLINK_MAX_VPINS 32
#endif

#ifndef MICRONLINK_OFFLINE_BUF
#define MICRONLINK_OFFLINE_BUF 16
#endif

typedef void (*MicronVPinHandler)(uint8_t vpin, const char* value);
typedef void (*MicronMqttPublishFn)(const char* topic, const char* payload);

struct MicronCalibration {
  float slope;
  float offset;
};

struct MicronOfflineFrame {
  char topic[64];
  char payload[128];
  bool occupied;
};

class MicronLinkClient {
 public:
  MicronLinkClient();

  void begin(const char* deviceId, Stream& serialPort = Serial);
  void setMqttPublisher(MicronMqttPublishFn fn);
  void onVirtualPin(uint8_t vpin, MicronVPinHandler handler);
  void setCalibration(uint8_t vpin, float slope, float offset);

  float applyCalibration(uint8_t vpin, float rawValue) const;
  void virtualWrite(uint8_t vpin, float value, const char* unit = "");
  void virtualWriteCalibrated(uint8_t vpin, float rawValue, const char* unit = "");
  void reportPinState(uint8_t gpio, const char* mode, int value);
  void flushOfflineBuffer();
  void loop();

 private:
  const char* _deviceId;
  Stream* _serial;
  MicronMqttPublishFn _mqttPublish;
  MicronVPinHandler _handlers[MICRONLINK_MAX_VPINS];
  MicronCalibration _cal[MICRONLINK_MAX_VPINS];
  MicronOfflineFrame _outbox[MICRONLINK_OFFLINE_BUF];
  uint8_t _outboxHead;
  char _rxBuf[160];
  uint8_t _rxLen;

  void _handleLine(const char* line);
  void _enqueueOffline(const char* topic, const char* payload);
};

extern MicronLinkClient MicronLink;
