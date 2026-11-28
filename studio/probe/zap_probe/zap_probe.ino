// ZapLabs probe — turns an Arduino Uno or Nano (ATmega328P) into a telemetry
// probe for ZapLabs Studio's compare mode. It samples A0–A5 and D2–D13 and
// streams ZP1 lines over USB serial at 115200 baud (see zap_frame.h).
//
// Wiring: probe GND to the board's ground, then each lead to a node. Every
// pin is a high-impedance input. Inputs must stay between 0 V and the probe's
// own supply (about 5 V) — anything else can destroy the pin.
//
// On request the probe also makes a fast capture: one analog lead, sampled as
// fast as the converter is specified to run, optionally with one digital lead
// driven as an output to make the edge that is captured. That is the only time
// a lead is not an input, and the lead is released when the capture is over.
#include <Arduino.h>
#include "zap_frame.h"

static const char FIRMWARE[] = "zap-probe/1.1";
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

#if defined(__AVR_ATmega328P__) || defined(__AVR_ATmega328__) || defined(__AVR_ATmega168__)
#define ZP_HAS_BURST 1
#else
#define ZP_HAS_BURST 0
#endif

// Fast capture. The converter's clock is the system clock divided by 16:
// 1 MHz on a 16 MHz board, the fastest the ATmega328P datasheet specifies
// (50 kHz to 1 MHz, table 29-15). Above 200 kHz the datasheet no longer
// promises 10 good bits: absolute accuracy goes from 2 to 4.5 counts.
// A conversion takes 13 converter clocks and the next one starts on the clock
// edge after it is asked for, so restarting at once gives one sample every 14
// clocks: 71 428 samples a second.
static const uint32_t BURST_RATE = F_CPU / 16 / 14;
static const uint8_t BURST_BITS = 10;
// Two bytes a sample. With the serial buffers and the line buffer this leaves
// about 600 of the Uno's 2048 bytes for the stack.
static const uint16_t BURST_MAX = ZP_HAS_BURST ? 512 : 0;
static const uint16_t BURST_REST_MAX_MS = 5000;
static const uint32_t BURST_LEAD_MAX_US = 400000UL;

static char line[ZP_LINE_MAX];
static uint16_t seq = 0;
static uint16_t sinceHello = HELLO_EVERY;   // so the first frame follows a hello
static uint32_t nextAt = 0;

static char command[ZP_COMMAND_MAX];
static uint8_t commandLen = 0;
static bool hostKnowsBursts = false;        // set by $ZPC,H: hellos then carry the capture capabilities

enum { BURST_IDLE, BURST_RESTING, BURST_SETTLING };
static uint8_t burstState = BURST_IDLE;
static zp_burst_request burst;
static uint32_t burstDueAt = 0;
#if ZP_HAS_BURST
static const uint8_t BURST_PRESCALER = _BV(ADPS2);              // divide by 16
static uint16_t burstSamples[BURST_MAX];
// The core's clock, which stands still while a capture has interrupts off.
extern volatile unsigned long timer0_millis;
extern volatile unsigned long timer0_overflow_count;
#endif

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
  uint16_t vcc = readVccMv();
  uint8_t n = hostKnowsBursts
    ? zp_format_hello_caps(line, FIRMWARE, vcc, FRAME_HZ, ADC_BITS, BURST_MAX, BURST_RATE, BURST_BITS)
    : zp_format_hello(line, FIRMWARE, vcc, FRAME_HZ, ADC_BITS);
  Serial.write((const uint8_t *)line, n);
  sinceHello = 0;
}

static void sendBurstHead(const zp_burst_request *r, uint8_t status, uint32_t elapsedUs) {
  uint8_t n = zp_format_burst_head(line, r, status, elapsedUs, BURST_BITS);
  Serial.write((const uint8_t *)line, n);
}

static void releaseBurstPin() {
  if (burst.pin) pinMode(burst.pin, INPUT);
  burstState = BURST_IDLE;
}

#if ZP_HAS_BURST
// The capture itself. The pin is already an output at its idle level.
static void runBurst() {
  Serial.flush();                           // nothing may interrupt the capture to send a byte

  volatile uint8_t unused = 0;
  volatile uint8_t *out = &unused;
  uint8_t mask = 0;
  if (burst.pin) {
    out = portOutputRegister(digitalPinToPort(burst.pin));
    mask = digitalPinToBitMask(burst.pin);
  }
  const uint8_t atIdle = *out;
  const uint8_t atFirst = burst.first ? (atIdle | mask) : (atIdle & (uint8_t)~mask);
  const uint8_t atFlip = atFirst ^ mask;

  const uint8_t adcsra = ADCSRA;
  const uint8_t tccr1a = TCCR1A;
  const uint8_t tccr1b = TCCR1B;
  const uint8_t start = _BV(ADEN) | _BV(ADSC) | BURST_PRESCALER;
  ADMUX = _BV(REFS0) | burst.ch;
  // The first conversions after the channel and the clock change are thrown away.
  for (uint8_t i = 0; i < 2; i++) {
    ADCSRA = start;
    while (ADCSRA & _BV(ADSC)) {}
  }

  if (burst.lead_us) {
    *out = atFirst;
    const uint32_t from = micros();
    while ((uint32_t)(micros() - from) < burst.lead_us) {}
  }

  uint16_t *p = burstSamples;
  uint16_t *const last = burstSamples + burst.n - 1;
  // The pin flips when the conversion before sample `flip_at` has finished.
  uint16_t *const flip = (burst.pin && burst.flip_at >= 1 && burst.flip_at < burst.n)
    ? burstSamples + burst.flip_at - 1 : last;

  // Interrupts are off for the capture: an interrupt between two conversions
  // would move every later sample. Timer 1 counts the capture's real length
  // in half microseconds (at 16 MHz), which is what the host times it by.
  const uint8_t sreg = SREG;
  cli();
  const uint8_t timer0At = TCNT0;
  TCCR1A = 0;
  TCCR1B = _BV(CS11);                       // system clock / 8
  TCNT1 = 0;
  if (!burst.lead_us) *out = atFirst;

  // Each conversion is restarted the moment the one before it ends, before
  // its result is stored. The restart then always falls inside the same
  // converter clock period, so the samples are exactly 14 clocks apart.
  ADCSRA = start;
  while (p != flip) {
    while (ADCSRA & _BV(ADSC)) {}
    ADCSRA = start;
    *p++ = ADC;
  }
  if (flip != last) {
    while (ADCSRA & _BV(ADSC)) {}
    ADCSRA = start;
    // The edge. The conversion just asked for starts on the next converter
    // clock and samples a clock and a half after that, so sample `flip_at`
    // is taken about 2 µs after the pin moves.
    *out = atFlip;
    *p++ = ADC;
    while (p != last) {
      while (ADCSRA & _BV(ADSC)) {}
      ADCSRA = start;
      *p++ = ADC;
    }
  }
  while (ADCSRA & _BV(ADSC)) {}
  *p = ADC;
  const uint16_t ticks = TCNT1;

  *out = atIdle;
  TCCR1B = tccr1b;
  TCCR1A = tccr1a;
  ADCSRA = adcsra;
  // Timer 0 kept counting but its overflows were not served. One is still
  // pending and will be; the clock is moved on by the rest.
  const uint16_t overflows = (uint16_t)((timer0At + (ticks >> 3)) >> 8);
  if (overflows > 1) {
    const uint16_t lost = overflows - 1;
    timer0_overflow_count += lost;
    timer0_millis += lost + (lost * 3) / 125;
  }
  SREG = sreg;

  burstDueAt = millis() + burst.rest_ms;
  burstState = BURST_SETTLING;

  sendBurstHead(&burst, ZP_BURST_OK, ((uint32_t)ticks * 8) / (F_CPU / 1000000UL));
  uint16_t sum = 0;
  for (uint16_t at = 0; at < burst.n; at += ZP_BURST_LINE_SAMPLES) {
    const uint16_t left = burst.n - at;
    const uint8_t count = left < ZP_BURST_LINE_SAMPLES ? (uint8_t)left : ZP_BURST_LINE_SAMPLES;
    for (uint8_t i = 0; i < count; i++) sum += burstSamples[at + i];
    uint8_t n = zp_format_burst_data(line, burst.id, at, burstSamples + at, count);
    Serial.write((const uint8_t *)line, n);
  }
  uint8_t n = zp_format_burst_end(line, burst.id, burst.n, sum);
  Serial.write((const uint8_t *)line, n);
  // The stream paused while the capture was sent: pick the pace up from here.
  nextAt = micros();
}
#endif

static void handleCommand() {
  zp_burst_request r;
  const uint8_t kind = zp_parse_command(command, commandLen, &r);
  if (kind == ZP_CMD_ASK) {
    hostKnowsBursts = true;
    sinceHello = HELLO_EVERY;
    return;
  }
  if (kind != ZP_CMD_BURST) return;
  const bool pinOk = r.pin == 0 || (r.pin >= FIRST_DIGITAL && r.pin <= LAST_DIGITAL);
  if (r.ch >= ZP_ANALOG_CHANNELS || r.n < 1 || r.n > BURST_MAX || !pinOk || r.flip_at > r.n
      || r.rest_ms > BURST_REST_MAX_MS || r.lead_us > BURST_LEAD_MAX_US) {
    sendBurstHead(&r, ZP_BURST_REFUSED, 0);
    return;
  }
  if (burstState != BURST_IDLE) {
    sendBurstHead(&r, ZP_BURST_BUSY, 0);
    return;
  }
  burst = r;
  if (burst.pin) {
    // Level first, then output, so the pin never drives the wrong way.
    digitalWrite(burst.pin, burst.idle ? HIGH : LOW);
    pinMode(burst.pin, OUTPUT);
  }
  burstDueAt = millis() + (burst.pin ? burst.rest_ms : 0);
  burstState = BURST_RESTING;
}

void setup() {
  for (uint8_t pin = FIRST_DIGITAL; pin <= LAST_DIGITAL; pin++) pinMode(pin, INPUT);
  Serial.begin(115200);
  nextAt = micros();
}

void loop() {
  // '?' asks for a hello now; a line that starts with '$' is a command.
  while (Serial.available() > 0) {
    const char c = (char)Serial.read();
    if (c == '?') sinceHello = HELLO_EVERY;
    if (c == '\n' || c == '\r') {
      if (commandLen) handleCommand();
      commandLen = 0;
    } else if (c == '$') {
      command[0] = c;
      commandLen = 1;
    } else if (commandLen) {
      // a line too long to be a command is dropped whole
      if (commandLen < ZP_COMMAND_MAX) command[commandLen++] = c; else commandLen = 0;
    }
  }

  if (burstState != BURST_IDLE && (int32_t)(millis() - burstDueAt) >= 0) {
#if ZP_HAS_BURST
    if (burstState == BURST_RESTING) runBurst(); else releaseBurstPin();
#else
    releaseBurstPin();
#endif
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
