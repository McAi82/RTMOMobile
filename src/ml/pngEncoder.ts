// src/ml/pngEncoder.ts

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let c = 0xffffffff;
  for (let i = start; i < end; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  const MOD = 65521;
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i++) {
    a = (a + bytes[i]) % MOD;
    b = (b + a) % MOD;
  }
  return ((b << 16) | a) >>> 0;
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out, 4, 8 + data.length));
  return out;
}

/**
 * @param rgb  side*side*3 bytes, row-major, top row first, R,G,B order.
 * @param side width and height in pixels.
 */
export function encodePngRgb(rgb: Uint8Array, side: number): Uint8Array {
  if (rgb.length !== side * side * 3) {
    throw new Error(
      `[pngEncoder] expected ${side * side * 3} bytes, got ${rgb.length}`,
    );
  }

  // Each scanline is prefixed with a filter-type byte (0 = none).
  const stride = side * 3;
  const raw = new Uint8Array((stride + 1) * side);
  for (let y = 0; y < side; y++) {
    const o = y * (stride + 1);
    raw[o] = 0;
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), o + 1);
  }

  // zlib stream made of "stored" (uncompressed) deflate blocks.
  const BLOCK = 65535;
  const blocks = Math.max(1, Math.ceil(raw.length / BLOCK));
  const zlib = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  let p = 0;
  zlib[p++] = 0x78;
  zlib[p++] = 0x01;
  for (let b = 0; b < blocks; b++) {
    const start = b * BLOCK;
    const len = Math.min(BLOCK, raw.length - start);
    zlib[p++] = b === blocks - 1 ? 1 : 0; // BFINAL, BTYPE=00
    zlib[p++] = len & 0xff;
    zlib[p++] = (len >> 8) & 0xff;
    zlib[p++] = ~len & 0xff;
    zlib[p++] = (~len >> 8) & 0xff;
    zlib.set(raw.subarray(start, start + len), p);
    p += len;
  }
  const adler = adler32(raw);
  zlib[p++] = (adler >>> 24) & 0xff;
  zlib[p++] = (adler >>> 16) & 0xff;
  zlib[p++] = (adler >>> 8) & 0xff;
  zlib[p++] = adler & 0xff;

  const ihdr = new Uint8Array(13);
  const ihdrView = new DataView(ihdr.buffer);
  ihdrView.setUint32(0, side);
  ihdrView.setUint32(4, side);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB
  // compression, filter, interlace stay 0

  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [
    signature,
    makeChunk("IHDR", ihdr),
    makeChunk("IDAT", zlib),
    makeChunk("IEND", new Uint8Array(0)),
  ];

  const total = parts.reduce((n, part) => n + part.length, 0);
  const png = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    png.set(part, offset);
    offset += part.length;
  }
  return png;
}