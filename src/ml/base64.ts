// src/ml/base64.ts
//
// Single base64 implementation shared by the frame worklet and the JS
// thread. Previously the encoder existed twice (worklet + JS copy).

const B64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

const B64_LOOKUP = (() => {
  const lookup = new Uint8Array(256);
  for (let i = 0; i < B64_CHARS.length; i++) {
    lookup[B64_CHARS.charCodeAt(i)] = i;
  }
  return lookup;
})();

/** Callable from both the worklet runtime and the JS thread. */
export function uint8ToBase64(bytes: Uint8Array): string {
  "worklet";
  // Build in 4 KB chunks and join once. Appending to one string a character
  // at a time re-copies the whole string and is slow on the frame thread.
  const parts: string[] = [];
  let result = "";
  const len = bytes.length;
  for (let i = 0; i < len; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < len ? bytes[i + 1] : 0;
    const b2 = i + 2 < len ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    result += B64_CHARS[(triple >> 18) & 0x3f];
    result += B64_CHARS[(triple >> 12) & 0x3f];
    result += i + 1 < len ? B64_CHARS[(triple >> 6) & 0x3f] : "=";
    result += i + 2 < len ? B64_CHARS[triple & 0x3f] : "=";
    if (result.length >= 4096) {
      parts.push(result);
      result = "";
    }
  }
  parts.push(result);
  return parts.join("");
}

/** JS-thread only. Throws on malformed input instead of returning garbage. */
export function base64ToUint8(base64: string): Uint8Array {
  if (base64.length === 0 || base64.length % 4 !== 0) {
    throw new Error(`[base64] invalid length ${base64.length}`);
  }
  let byteLength = (base64.length / 4) * 3;
  if (base64.endsWith("==")) byteLength -= 2;
  else if (base64.endsWith("=")) byteLength -= 1;

  const bytes = new Uint8Array(byteLength);
  let p = 0;
  for (let i = 0; i < base64.length; i += 4) {
    const e1 = B64_LOOKUP[base64.charCodeAt(i)];
    const e2 = B64_LOOKUP[base64.charCodeAt(i + 1)];
    const e3 = B64_LOOKUP[base64.charCodeAt(i + 2)];
    const e4 = B64_LOOKUP[base64.charCodeAt(i + 3)];

    bytes[p++] = (e1 << 2) | (e2 >> 4);
    if (base64[i + 2] !== "=") bytes[p++] = ((e2 & 15) << 4) | (e3 >> 2);
    if (base64[i + 3] !== "=") bytes[p++] = ((e3 & 3) << 6) | e4;
  }
  return bytes;
}