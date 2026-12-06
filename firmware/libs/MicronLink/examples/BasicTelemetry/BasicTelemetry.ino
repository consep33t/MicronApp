#include <Arduino.h>
#include <MicronLink.h>

static const uint8_t LED_PIN = 2;

void onLedCommand(uint8_t vpin, const char* value) {
  int state = atoi(value);
  digitalWrite(LED_PIN, state ? HIGH : LOW);
  MicronLink.reportPinState(LED_PIN, "OUT", state ? 1 : 0);
}

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);

  MicronLink.begin("esp32-node-1", Serial);
  MicronLink.onVirtualPin(0, onLedCommand);
  MicronLink.setCalibration(1, 0.000806f, 0.0f);  // 12-bit ADC -> Volts
}

void loop() {
  MicronLink.loop();

  static unsigned long lastMs = 0;
  if (millis() - lastMs >= 2000) {
    lastMs = millis();
    int rawAdc = analogRead(34);
    MicronLink.virtualWriteCalibrated(1, static_cast<float>(rawAdc), "V");
    MicronLink.reportPinState(34, "ADC", rawAdc);
  }
}
