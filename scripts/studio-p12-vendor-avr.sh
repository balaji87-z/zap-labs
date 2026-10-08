#!/usr/bin/env bash
# P12 §14 — vendor the AVR compile toolchain for the server-side compile
# service (locked decision #8). Downloads the EXACT pinned tarballs, verifies
# SHA-256 checksums, and extracts into vendor/avr/ (toolchain, includes
# avr-libc headers + libs) and vendor/arduino-core/ (ArduinoCore-avr 1.8.6 —
# the Uno core sources compiled once to cached objects). Idempotent: existing
# marker files short-circuit. No root required — everything is user-space.
#
# Sourced URLs + hashes (proven 2026-10-08 on this box, blink+Serial → valid
# Intel HEX, 2,956 / 32,256 B flash):
#   avr-gcc 7.3.0-atmel3.6.1-arduino7 (36 MB → 215 MB, extracts to avr/)
#   ArduinoCore-avr 1.8.6 (25 MB; downloads.arduino.cc/cores 404s — use GitHub)
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p vendor

TC_URL="http://downloads.arduino.cc/tools/avr-gcc-7.3.0-atmel3.6.1-arduino7-x86_64-pc-linux-gnu.tar.bz2"
TC_SHA="bd8c37f6952a2130ac9ee32c53f6a660feb79bee8353c8e289eb60fdcefed91e"
CORE_URL="https://github.com/Arduino/ArduinoCore-avr/archive/refs/tags/1.8.6.tar.gz"
CORE_SHA="49241fd5e504482b94954b5843c7d69ce38ebc1ab47ad3b677e8bb77e0cb8fe6"

if [ -f vendor/avr/bin/avr-gcc ] && [ -x vendor/avr/bin/avr-gcc ]; then
  echo "toolchain already vendored: $(vendor/avr/bin/avr-gcc --version | head -1)"
else
  echo "fetching avr-gcc toolchain…"
  curl -fsSL -o /tmp/avr-gcc-vendor.tar.bz2 "$TC_URL"
  echo "$TC_SHA  /tmp/avr-gcc-vendor.tar.bz2" | sha256sum -c - >/dev/null
  echo "checksum ok — extracting…"
  tar xjf /tmp/avr-gcc-vendor.tar.bz2 -C vendor   # extracts to vendor/avr
  rm -f /tmp/avr-gcc-vendor.tar.bz2
  echo "toolchain: $(vendor/avr/bin/avr-gcc --version | head -1)"
fi

if [ -f vendor/arduino-core/cores/arduino/Arduino.h ]; then
  echo "arduino core already vendored"
else
  echo "fetching ArduinoCore-avr 1.8.6…"
  curl -fsSL -o /tmp/arduino-core-vendor.tar.gz "$CORE_URL"
  echo "$CORE_SHA  /tmp/arduino-core-vendor.tar.gz" | sha256sum -c - >/dev/null
  mkdir -p vendor/arduino-core
  tar xzf /tmp/arduino-core-vendor.tar.gz -C vendor/arduino-core --strip-components=1
  rm -f /tmp/arduino-core-vendor.tar.gz
  echo "core: $(ls vendor/arduino-core/cores/arduino | wc -l) files in cores/arduino"
fi
echo "vendor complete."
