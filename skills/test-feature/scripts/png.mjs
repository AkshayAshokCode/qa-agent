// Is this screenshot one flat colour? Some emulators return an all-white image, and
// every check that reads the image would then pass. Plain Node, no dependencies.
import { readFileSync } from "node:fs";
import { inflateSync } from "node:zlib";

export function looksBlank(file) {
  const b = readFileSync(file);
  if (b.length < 33 || b.toString("latin1", 1, 4) !== "PNG") return false; // not a PNG: can't tell
  const width = b.readUInt32BE(16), height = b.readUInt32BE(20), depth = b[24], channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[b[25]];
  if (b[28]) return false; // interlaced
  const data = [];
  for (let i = 8; i + 8 <= b.length;) {
    const len = b.readUInt32BE(i);
    if (b.toString("latin1", i + 4, i + 8) === "IDAT") data.push(b.subarray(i + 8, i + 8 + len));
    i += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(data)), stride = 1 + Math.ceil((width * channels * depth) / 8), bpp = Math.max(1, (channels * depth) / 8);
  // In a one-colour image every row either repeats one pixel (stored as is) or is
  // stored as "same as the pixel before/above", which is all zeros after the first pixel.
  let flat = 0;
  for (let y = 0; y < height; y++) {
    const row = raw.subarray(y * stride + 1, (y + 1) * stride);
    const same = raw[y * stride] === 0 ? row.subarray(bpp).every((v, i) => v === row[i]) : row.subarray(bpp).every((v) => v === 0);
    if (same) flat++;
  }
  return flat / height > 0.99;
}
