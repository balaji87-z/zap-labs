// ZP1 line formatting for the ZapLabs probe. Plain C with no Arduino
// dependency, so the same code is compiled for the AVR and, by the tests,
// for the host — where its output is fed to the Studio's decoder
// (studio/app/src/canvas/probe.ts).
//
//   $ZPH,1,<firmware>,<vref mV>,<frames/s>,<adc bits>*CS\r\n
//   $ZPF,<seq>,<ms>,<a0>,<a1>,<a2>,<a3>,<a4>,<a5>,<digital mask hex>*CS\r\n
//
// CS is the XOR of every byte between '$' and '*', as two upper-case hex
// digits. The digital mask's bit 0 is D2 and bit 11 is D13.
#ifndef ZAP_FRAME_H
#define ZAP_FRAME_H

#include <stdint.h>

#define ZP_PROTO 1
#define ZP_ANALOG_CHANNELS 6
// The longest frame is 60 bytes; a hello with a 40-character firmware name is 66.
#define ZP_LINE_MAX 72
#define ZP_FIRMWARE_MAX 40

static inline char zp_hex_digit(uint8_t v) {
  return (char)(v < 10 ? '0' + v : 'A' + (v - 10));
}

static inline char *zp_put_str(char *p, const char *s, uint8_t max) {
  while (*s && max--) *p++ = *s++;
  return p;
}

static inline char *zp_put_u32(char *p, uint32_t v) {
  char t[10];
  uint8_t n = 0;
  do { t[n++] = (char)('0' + (v % 10)); v /= 10; } while (v);
  while (n) *p++ = t[--n];
  return p;
}

// Hex without leading zeros, at least one digit.
static inline char *zp_put_hex16(char *p, uint16_t v) {
  uint8_t started = 0;
  for (int8_t shift = 12; shift >= 0; shift -= 4) {
    uint8_t d = (uint8_t)((v >> shift) & 0xF);
    if (d || started || shift == 0) { *p++ = zp_hex_digit(d); started = 1; }
  }
  return p;
}

// Appends "*CS\r\n" and a terminating NUL; returns the line's length.
static inline uint8_t zp_seal(char *line, char *p) {
  uint8_t x = 0;
  for (char *q = line + 1; q < p; q++) x ^= (uint8_t)*q;
  *p++ = '*';
  *p++ = zp_hex_digit((uint8_t)(x >> 4));
  *p++ = zp_hex_digit((uint8_t)(x & 0xF));
  *p++ = '\r';
  *p++ = '\n';
  *p = 0;
  return (uint8_t)(p - line);
}

// `line` must hold ZP_LINE_MAX bytes.
static inline uint8_t zp_format_frame(char *line, uint16_t seq, uint32_t ms,
                                      const uint16_t analog[ZP_ANALOG_CHANNELS], uint16_t dmask) {
  char *p = zp_put_str(line, "$ZPF,", 5);
  p = zp_put_u32(p, seq);
  *p++ = ',';
  p = zp_put_u32(p, ms);
  *p++ = ',';
  for (uint8_t i = 0; i < ZP_ANALOG_CHANNELS; i++) {
    p = zp_put_u32(p, analog[i]);
    *p++ = ',';
  }
  p = zp_put_hex16(p, (uint16_t)(dmask & 0x0FFF));
  return zp_seal(line, p);
}

// `firmware` must not contain ',' or '*'; it is cut at ZP_FIRMWARE_MAX characters.
static inline uint8_t zp_format_hello(char *line, const char *firmware, uint16_t vref_mv,
                                      uint16_t hz, uint8_t adc_bits) {
  char *p = zp_put_str(line, "$ZPH,", 5);
  p = zp_put_u32(p, ZP_PROTO);
  *p++ = ',';
  p = zp_put_str(p, firmware, ZP_FIRMWARE_MAX);
  *p++ = ',';
  p = zp_put_u32(p, vref_mv);
  *p++ = ',';
  p = zp_put_u32(p, hz);
  *p++ = ',';
  p = zp_put_u32(p, adc_bits);
  return zp_seal(line, p);
}

#endif
