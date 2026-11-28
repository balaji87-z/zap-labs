// A ZIP writer that only stores (P18): the fabrication package is a handful
// of small text files, so there is nothing to gain from compression and no
// reason to ship a compression library. Method 0, CRC-32, local headers, a
// central directory and the end record: what every unzip reads.
//
// File times are fixed (1 January 1980, the format's zero) unless a date is
// given, so the same board always gives the same bytes.

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(data: Uint8Array): number {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i++) c = TABLE[(c ^ data[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

export interface ZipEntry { name: string; data: Uint8Array }

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

function dosTime(date: Date | undefined): { time: number; day: number } {
  if (!date || date.getUTCFullYear() < 1980) return { time: 0, day: (1 << 5) | 1 };
  return {
    time: (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1),
    day: ((date.getUTCFullYear() - 1980) << 9) | ((date.getUTCMonth() + 1) << 5) | date.getUTCDate(),
  };
}

export function zipStore(entries: ZipEntry[], date?: Date): Uint8Array {
  const { time, day } = dosTime(date);
  const names = entries.map((e) => utf8(e.name));
  const seen = new Set<string>();
  for (const e of entries) {
    if (!e.name || seen.has(e.name)) throw new Error(`zip: duplicate or empty entry name "${e.name}"`);
    seen.add(e.name);
  }
  let size = 22;
  entries.forEach((e, i) => { size += 30 + names[i].length + e.data.length + 46 + names[i].length; });
  const out = new Uint8Array(size);
  const view = new DataView(out.buffer);
  const FLAG_UTF8 = 0x0800;
  let at = 0;
  const offsets: number[] = [];
  const crcs: number[] = [];

  entries.forEach((e, i) => {
    const crc = crc32(e.data);
    offsets.push(at);
    crcs.push(crc);
    view.setUint32(at, 0x04034B50, true);          // local file header
    view.setUint16(at + 4, 20, true);              // version needed: 2.0
    view.setUint16(at + 6, FLAG_UTF8, true);
    view.setUint16(at + 8, 0, true);               // method 0: stored
    view.setUint16(at + 10, time, true);
    view.setUint16(at + 12, day, true);
    view.setUint32(at + 14, crc, true);
    view.setUint32(at + 18, e.data.length, true);  // compressed size
    view.setUint32(at + 22, e.data.length, true);  // uncompressed size
    view.setUint16(at + 26, names[i].length, true);
    view.setUint16(at + 28, 0, true);              // extra field length
    out.set(names[i], at + 30);
    out.set(e.data, at + 30 + names[i].length);
    at += 30 + names[i].length + e.data.length;
  });

  const dirStart = at;
  entries.forEach((e, i) => {
    view.setUint32(at, 0x02014B50, true);          // central directory header
    view.setUint16(at + 4, 20, true);              // version made by
    view.setUint16(at + 6, 20, true);              // version needed
    view.setUint16(at + 8, FLAG_UTF8, true);
    view.setUint16(at + 10, 0, true);
    view.setUint16(at + 12, time, true);
    view.setUint16(at + 14, day, true);
    view.setUint32(at + 16, crcs[i], true);
    view.setUint32(at + 20, e.data.length, true);
    view.setUint32(at + 24, e.data.length, true);
    view.setUint16(at + 28, names[i].length, true);
    // extra, comment, disk number, internal and external attributes: all zero
    view.setUint32(at + 42, offsets[i], true);
    out.set(names[i], at + 46);
    at += 46 + names[i].length;
  });

  view.setUint32(at, 0x06054B50, true);            // end of central directory
  view.setUint16(at + 8, entries.length, true);    // entries on this disk
  view.setUint16(at + 10, entries.length, true);   // entries in total
  view.setUint32(at + 12, at - dirStart, true);
  view.setUint32(at + 16, dirStart, true);
  return out;
}

export const zipText = (files: Array<{ name: string; text: string }>, date?: Date): Uint8Array =>
  zipStore(files.map((f) => ({ name: f.name, data: utf8(f.text) })), date);
