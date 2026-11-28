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
//
// Fast capture. The host asks; a probe that is never asked sends only the two
// lines above.
//
//   host:   $ZPC,H*CS\n       every hello from now on also carries
//                             ,<max samples>,<samples/s>,<bits> before the '*'
//   host:   $ZPC,B,<id>,<ch>,<n>,<pin>,<idle>,<first>,<rest ms>,<lead us>,<flip at>*CS\n
//   probe:  $ZPB,<id>,<status>,<ch>,<n>,<pin>,<idle>,<first>,<flip at>,<elapsed us>,<bits>*CS\r\n
//           $ZPD,<id>,<offset>,<three hex digits per sample, up to 16 samples>*CS\r\n
//           $ZPE,<id>,<n>,<sum of the samples mod 65536, hex>*CS\r\n
#ifndef ZAP_FRAME_H
#define ZAP_FRAME_H

#include <stdint.h>

#define ZP_PROTO 1
#define ZP_ANALOG_CHANNELS 6
// The longest frame is 60 bytes; a hello with a 40-character firmware name and
// its capture capabilities is 86; a line of capture data is 69.
#define ZP_LINE_MAX 96
#define ZP_FIRMWARE_MAX 40
#define ZP_BURST_LINE_SAMPLES 16
// The longest command is 45 bytes.
#define ZP_COMMAND_MAX 48

#define ZP_BURST_OK 0
#define ZP_BURST_REFUSED 1
#define ZP_BURST_BUSY 2

#define ZP_CMD_NONE 0     // not a command, or damaged: ignored
#define ZP_CMD_ASK 1
#define ZP_CMD_BURST 2

typedef struct {
  uint16_t id;
  uint8_t ch;
  uint16_t n;
  uint8_t pin;        // 0: drive nothing
  uint8_t idle;
  uint8_t first;
  uint16_t rest_ms;
  uint32_t lead_us;
  uint16_t flip_at;
} zp_burst_request;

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

// A hello that also says what the fast capture can do.
static inline uint8_t zp_format_hello_caps(char *line, const char *firmware, uint16_t vref_mv,
                                           uint16_t hz, uint8_t adc_bits, uint16_t burst_max,
                                           uint32_t burst_rate, uint8_t burst_bits) {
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
  *p++ = ',';
  p = zp_put_u32(p, burst_max);
  *p++ = ',';
  p = zp_put_u32(p, burst_rate);
  *p++ = ',';
  p = zp_put_u32(p, burst_bits);
  return zp_seal(line, p);
}

static inline uint8_t zp_format_burst_head(char *line, const zp_burst_request *r, uint8_t status,
                                           uint32_t elapsed_us, uint8_t bits) {
  char *p = zp_put_str(line, "$ZPB,", 5);
  p = zp_put_u32(p, r->id);
  *p++ = ',';
  p = zp_put_u32(p, status);
  *p++ = ',';
  p = zp_put_u32(p, r->ch);
  *p++ = ',';
  p = zp_put_u32(p, r->n);
  *p++ = ',';
  p = zp_put_u32(p, r->pin);
  *p++ = ',';
  p = zp_put_u32(p, r->idle);
  *p++ = ',';
  p = zp_put_u32(p, r->first);
  *p++ = ',';
  p = zp_put_u32(p, r->flip_at);
  *p++ = ',';
  p = zp_put_u32(p, elapsed_us);
  *p++ = ',';
  p = zp_put_u32(p, bits);
  return zp_seal(line, p);
}

// `count` samples (at most ZP_BURST_LINE_SAMPLES), the first of them sample `offset`.
static inline uint8_t zp_format_burst_data(char *line, uint16_t id, uint16_t offset,
                                           const uint16_t *samples, uint8_t count) {
  char *p = zp_put_str(line, "$ZPD,", 5);
  p = zp_put_u32(p, id);
  *p++ = ',';
  p = zp_put_u32(p, offset);
  *p++ = ',';
  for (uint8_t i = 0; i < count; i++) {
    uint16_t v = samples[i];
    *p++ = zp_hex_digit((uint8_t)((v >> 8) & 0xF));
    *p++ = zp_hex_digit((uint8_t)((v >> 4) & 0xF));
    *p++ = zp_hex_digit((uint8_t)(v & 0xF));
  }
  return zp_seal(line, p);
}

static inline uint8_t zp_format_burst_end(char *line, uint16_t id, uint16_t n, uint16_t sum) {
  char *p = zp_put_str(line, "$ZPE,", 5);
  p = zp_put_u32(p, id);
  *p++ = ',';
  p = zp_put_u32(p, n);
  *p++ = ',';
  p = zp_put_hex16(p, sum);
  return zp_seal(line, p);
}

// Reads a decimal number no larger than `limit`. Returns 0 when there is no
// digit or the number is too large.
static inline uint8_t zp_take_u32(const char **pp, const char *end, uint32_t limit, uint32_t *out) {
  const char *p = *pp;
  uint32_t v = 0;
  while (p < end && *p >= '0' && *p <= '9') {
    uint32_t d = (uint32_t)(*p - '0');
    if (v > limit / 10 || (v == limit / 10 && d > limit % 10)) return 0;
    v = v * 10 + d;
    p++;
  }
  if (p == *pp) return 0;
  *pp = p;
  *out = v;
  return 1;
}

// One line from the host, without its line ending: "$ZPC,H*CS" or
// "$ZPC,B,…*CS". Anything else, and anything whose checksum is wrong, is
// ZP_CMD_NONE: a command makes a pin an output, so noise must never be one.
// The values are only checked for fitting their fields; what the probe can
// carry out is the sketch's to decide.
static inline uint8_t zp_parse_command(const char *line, uint8_t len, zp_burst_request *r) {
  if (len < 9 || line[0] != '$' || line[len - 3] != '*') return ZP_CMD_NONE;
  uint8_t x = 0;
  for (uint8_t i = 1; i < (uint8_t)(len - 3); i++) x ^= (uint8_t)line[i];
  if (line[len - 2] != zp_hex_digit((uint8_t)(x >> 4)) || line[len - 1] != zp_hex_digit((uint8_t)(x & 0xF))) return ZP_CMD_NONE;
  if (line[1] != 'Z' || line[2] != 'P' || line[3] != 'C' || line[4] != ',') return ZP_CMD_NONE;
  const char *p = line + 5;
  const char *end = line + len - 3;
  if (end - p == 1 && *p == 'H') return ZP_CMD_ASK;
  if (end - p < 3 || p[0] != 'B' || p[1] != ',') return ZP_CMD_NONE;
  p += 2;
  uint32_t v[9];
  static const uint32_t limit[9] = { 65535UL, 255UL, 65535UL, 255UL, 1UL, 1UL, 65535UL, 4294967295UL, 65535UL };
  for (uint8_t i = 0; i < 9; i++) {
    if (!zp_take_u32(&p, end, limit[i], &v[i])) return ZP_CMD_NONE;
    if (i < 8) {
      if (p >= end || *p != ',') return ZP_CMD_NONE;
      p++;
    }
  }
  if (p != end) return ZP_CMD_NONE;
  r->id = (uint16_t)v[0];
  r->ch = (uint8_t)v[1];
  r->n = (uint16_t)v[2];
  r->pin = (uint8_t)v[3];
  r->idle = (uint8_t)v[4];
  r->first = (uint8_t)v[5];
  r->rest_ms = (uint16_t)v[6];
  r->lead_us = v[7];
  r->flip_at = (uint16_t)v[8];
  return ZP_CMD_BURST;
}

#endif
