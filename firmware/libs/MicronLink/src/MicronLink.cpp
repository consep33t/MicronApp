#include "MicronLink.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

MicronLinkClient MicronLink;

MicronLinkClient::MicronLinkClient()
    : _deviceId("micron-node"),
      _serial(&Serial),
      _mqttPublish(nullptr),
      _outboxHead(0),
      _rxLen(0) {
  for (uint8_t i = 0; i < MICRONLINK_MAX_VPINS; ++i) {
    _handlers[i] = nullptr;
    _cal[i].slope = 1.0f;
    _cal[i].offset = 0.0f;
  }
  for (uint8_t i = 0; i < MICRONLINK_OFFLINE_BUF; ++i) {
    _outbox[i].occupied = false;
  }
}

void MicronLinkClient::begin(const char* deviceId, Stream& serialPort) {
  _deviceId = deviceId ? deviceId : "micron-node";
  _serial = &serialPort;
  _serial->print("{\"ml\":\"hello\",\"device\":\"");
  _serial->print(_deviceId);
  _serial->println("\",\"ver\":\"1.0.0\"}");
}

void MicronLinkClient::setMqttPublisher(MicronMqttPublishFn fn) {
  _mqttPublish = fn;
}

void MicronLinkClient::onVirtualPin(uint8_t vpin, MicronVPinHandler handler) {
  if (vpin < MICRONLINK_MAX_VPINS) {
    _handlers[vpin] = handler;
  }
}

void MicronLinkClient::setCalibration(uint8_t vpin, float slope, float offset) {
  if (vpin < MICRONLINK_MAX_VPINS) {
    _cal[vpin].slope = slope;
    _cal[vpin].offset = offset;
  }
}

float MicronLinkClient::applyCalibration(uint8_t vpin, float rawValue) const {
  if (vpin >= MICRONLINK_MAX_VPINS) return rawValue;
  return (_cal[vpin].slope * rawValue) + _cal[vpin].offset;
}

void MicronLinkClient::virtualWrite(uint8_t vpin, float value, const char* unit) {
  char payload[128];
  snprintf(
      payload,
      sizeof(payload),
      "{\"ml\":\"vpin\",\"device\":\"%s\",\"pin\":\"V%u\",\"val\":%.4f,\"unit\":\"%s\"}",
      _deviceId,
      static_cast<unsigned>(vpin),
      static_cast<double>(value),
      unit ? unit : "");

  if (_serial) {
    _serial->println(payload);
  }

  char topic[64];
  snprintf(topic, sizeof(topic), "iot/micronlink/%s/V%u", _deviceId, static_cast<unsigned>(vpin));
  if (_mqttPublish) {
    _mqttPublish(topic, payload);
  } else {
    _enqueueOffline(topic, payload);
  }
}

void MicronLinkClient::virtualWriteCalibrated(uint8_t vpin, float rawValue, const char* unit) {
  virtualWrite(vpin, applyCalibration(vpin, rawValue), unit);
}

void MicronLinkClient::reportPinState(uint8_t gpio, const char* mode, int value) {
  if (!_serial) return;
  char frame[128];
  snprintf(
      frame,
      sizeof(frame),
      "{\"ml\":\"pin\",\"device\":\"%s\",\"gpio\":%u,\"mode\":\"%s\",\"val\":%d}",
      _deviceId,
      static_cast<unsigned>(gpio),
      mode ? mode : "IO",
      value);
  _serial->println(frame);
}

void MicronLinkClient::_enqueueOffline(const char* topic, const char* payload) {
  MicronOfflineFrame& slot = _outbox[_outboxHead];
  strncpy(slot.topic, topic, sizeof(slot.topic) - 1);
  slot.topic[sizeof(slot.topic) - 1] = '\0';
  strncpy(slot.payload, payload, sizeof(slot.payload) - 1);
  slot.payload[sizeof(slot.payload) - 1] = '\0';
  slot.occupied = true;
  _outboxHead = (_outboxHead + 1) % MICRONLINK_OFFLINE_BUF;
}

void MicronLinkClient::flushOfflineBuffer() {
  if (!_mqttPublish) return;
  for (uint8_t i = 0; i < MICRONLINK_OFFLINE_BUF; ++i) {
    if (_outbox[i].occupied) {
      _mqttPublish(_outbox[i].topic, _outbox[i].payload);
      _outbox[i].occupied = false;
    }
  }
}

void MicronLinkClient::_handleLine(const char* line) {
  // Expected command protocol: ML:V0=1 or ML:V1=128
  if (strncmp(line, "ML:V", 4) != 0) return;
  const char* eq = strchr(line + 4, '=');
  if (!eq) return;
  int vpin = atoi(line + 4);
  if (vpin >= 0 && vpin < MICRONLINK_MAX_VPINS && _handlers[vpin]) {
    _handlers[vpin](static_cast<uint8_t>(vpin), eq + 1);
  }
}

void MicronLinkClient::loop() {
  if (!_serial) return;
  while (_serial->available() > 0) {
    char c = static_cast<char>(_serial->read());
    if (c == '\n' || c == '\r') {
      if (_rxLen > 0) {
        _rxBuf[_rxLen] = '\0';
        _handleLine(_rxBuf);
        _rxLen = 0;
      }
    } else if (_rxLen < sizeof(_rxBuf) - 1) {
      _rxBuf[_rxLen++] = c;
    }
  }
}
