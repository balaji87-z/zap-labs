// ZapLabs probe — turns an Arduino Uno or Nano (ATmega328P) into a telemetry
// probe for ZapLabs Studio's compare mode. It samples A0–A5 and D2–D13 and
// streams ZP1 lines over USB serial at 115200 baud (see zap_frame.h).
//
// Wiring: probe GND to the board's ground, then each lead to a node. Every
// pin is a high-impedance input. Inputs must stay between 0 V and the probe's
// own supply (about 5 V) — anything else can destroy the pin.
#include <Arduino.h>
#include "zap_frame.h"

static const char FIRMWARE[] = "zap-probe/1.0";
static const uint16_t FRAME_HZ = 100;
static const uint32_t FRAME_US = 1000000UL / FRAME_HZ;
static const uint16_t HELLO_EVERY = 2 * FRAME_HZ;   // frames between hellos
static const uint8_t ADC_BITS = 10;

// The internal reference is nominally 1100 mV but varies part to part. To
// calibrate: measure the 5V pin with a multimeter and scale this by
// (measured / reported), where reported is the reference the Studio shows.
static const uint32_t BANDGAP_MV = 1100;

static const uint8_t FIRST_DIGITAL = 2;
static const uint8_t LAST_DIGITAL = 13;

static char line[ZP_LINE_MAX];
static uint16_t seq = 0;
static uint16_t sinceHello = HELLO_EVERY;   // so the first frame follows a hello
static uint32_t nextAt = 0;

// The supply, which is also the ADC reference: measure the internal bandgap
// against AVcc and solve for AVcc.
static uint16_t readVccMv() {
#if defined(__AVR_ATmega328P__) || defined(__AVR_ATmega328__) || defined(__AVR_ATmega168__)
  ADMUX = _BV(REFS0) | _BV(MUX3) | _BV(MUX2) | _BV(MUX1);
  delay(3);   // the bandgap channel needs time to settle
  uint32_t sum = 0;
  for (uint8_t i = 0; i < 8; i++) {
    ADCSRA |= _BV(ADSC);
    while (bit_is_set(ADCSRA, ADSC)) {}
    sum += ADC;
  }
  uint16_t counts = (uint16_t)(sum / 8);
  if (counts == 0) return 5000;
  uint32_t mv = (BANDGAP_MV * 1023UL) / counts;
  return (uint16_t)(mv > 6000 ? 6000 : mv);
#else
  return 5000;
#endif
}

static void sendHello() {
  uint8_t n = zp_format_hello(line, FIRMWARE, readVccMv(), FRAME_HZ, ADC_BITS);
  Serial.write((const uint8_t *)line, n);
  sinceHello = 0;
}

void setup() {
  for (uint8_t pin = FIRST_DIGITAL; pin <= LAST_DIGITAL; pin++) pinMode(pin, INPUT);
  Serial.begin(115200);
  nextAt = micros();
}

void loop() {
  // '?' asks for a hello now.
  while (Serial.available() > 0) {
    if (Serial.read() == '?') sinceHello = HELLO_EVERY;
  }

  uint32_t now = micros();
  if ((int32_t)(now - nextAt) < 0) return;
  nextAt += FRAME_US;
  // After falling behind, resynchronise instead of sending a burst.
  if ((int32_t)(now - nextAt) > (int32_t)FRAME_US) nextAt = now + FRAME_US;

  if (sinceHello >= HELLO_EVERY) sendHello();

  uint16_t analog[ZP_ANALOG_CHANNELS];
  for (uint8_t i = 0; i < ZP_ANALOG_CHANNELS; i++) {
    // The first conversion after switching channel still carries charge from
    // the previous one when the source impedance is high; keep the second.
    analogRead(A0 + i);
    analog[i] = analogRead(A0 + i);
  }

  uint16_t dmask = 0;
  for (uint8_t pin = FIRST_DIGITAL; pin <= LAST_DIGITAL; pin++) {
    if (digitalRead(pin)) dmask |= (uint16_t)(1u << (pin - FIRST_DIGITAL));
  }

  uint8_t n = zp_format_frame(line, seq++, millis(), analog, dmask);
  Serial.write((const uint8_t *)line, n);
  sinceHello++;
}
