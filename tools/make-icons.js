// Génère les icônes PNG de « Mon Cap » (aiguille de boussole blanche dans un anneau, sur fond violet dégradé), sans dépendance.
const fs = require("fs"), path = require("path"), zlib = require("zlib");

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = b => { let c = -1; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
// Point dans un triangle (coordonnées normalisées)
function inTri(px, py, a, b, c) {
  const s = (p, q, r) => (p[0] - r[0]) * (q[1] - r[1]) - (q[0] - r[0]) * (p[1] - r[1]);
  const P = [px, py], d1 = s(P, a, b), d2 = s(P, b, c), d3 = s(P, c, a);
  const neg = d1 < 0 || d2 < 0 || d3 < 0, pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}
// Couleur d'un point : [alpha blanc] — anneau + aiguille (nord-est plein, sud-ouest translucide)
function shade(u, v) {
  const r = Math.hypot(u, v);
  if (r > 0.66 && r < 0.76) return 1;                 // anneau
  // aiguille orientée à 45° (vers le haut à droite)
  const c = Math.SQRT1_2, x = (u + v) * c, y = (v - u) * c; // repère tourné : x le long de l'aiguille
  const tip = [0.56, 0], tail = [-0.56, 0], l = [0, 0.15], rr = [0, -0.15];
  if (inTri(x, y, tip, l, rr)) return 1;
  if (inTri(x, y, tail, l, rr)) return 0.42;
  return 0;
}
function png(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const SS = 4;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * size);
      const bg = [Math.round(112 - 34 * t), Math.round(94 - 32 * t), Math.round(246 - 44 * t)];
      let cover = 0;
      for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
        const u = ((x + (sx + .5) / SS) / size - .5) * 2.2;
        const v = -(((y + (sy + .5) / SS) / size - .5) * 2.2);
        cover += shade(u, v);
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
