// Génère les icônes PNG (cœur blanc sur fond violet dégradé) sans dépendance.
const fs = require("fs"), path = require("path"), zlib = require("zlib");

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = b => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const SS = 4; // suréchantillonnage pour des bords lisses
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      // fond : dégradé diagonal violet
      const t = (x + y) / (2 * size);
      const bg = [Math.round(108 - 30 * t), Math.round(92 - 30 * t), Math.round(240 - 40 * t)];
      let cover = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const u = ((x + (sx + .5) / SS) / size - .5) * 2.9;
        const v = -(((y + (sy + .5) / SS) / size - .53) * 2.9);
        const a = u * u + v * v - 1;
        if (a * a * a - u * u * v * v * v <= 0) cover++;
      }
      const f = cover / (SS * SS);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      raw[o] = Math.round(bg[0] * (1 - f) + 255 * f);
      raw[o + 1] = Math.round(bg[1] * (1 - f) + 255 * f);
      raw[o + 2] = Math.round(bg[2] * (1 - f) + 255 * f);
      raw[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
const out = path.join(__dirname, "..", "public");
for (const s of [180, 192, 512]) fs.writeFileSync(path.join(out, `icon-${s}.png`), png(s));
console.log("icônes créées");
