// Draws the web app's icons (a white paw print on a warm gradient) as PNG files in web/icons/.
// Run once after changing the design: node scripts/make-icons.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function png(size, rgba) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const lerp = (a, b, t) => a + (b - a) * t;
const FROM = [244, 114, 48]; // warm orange
const TO = [238, 127, 172]; // soft pink

/** Paw shapes in unit space (0..1), centred; `scale` shrinks it into the maskable safe zone. */
function inPaw(x, y, scale) {
  const u = (x - 0.5) / scale + 0.5;
  const v = (y - 0.5) / scale + 0.5;
  const ell = (cx, cy, rx, ry) => ((u - cx) / rx) ** 2 + ((v - cy) / ry) ** 2 <= 1;
  return (
    ell(0.5, 0.64, 0.19, 0.155) || // main pad
    ell(0.27, 0.42, 0.075, 0.095) ||
    ell(0.4, 0.32, 0.075, 0.1) ||
    ell(0.6, 0.32, 0.075, 0.1) ||
    ell(0.73, 0.42, 0.075, 0.095)
  );
}

/** rounded: transparent corners (purpose "any"); otherwise full-bleed (maskable / Apple touch icon). */
function draw(size, { rounded, scale }) {
  const ss = 4; // supersampling for smooth edges
  const out = Buffer.alloc(size * size * 4);
  const radius = 0.22;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let bg = 0;
      let paw = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (px + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          let inside = true;
          if (rounded) {
            const dx = Math.max(radius - x, 0, x - (1 - radius));
            const dy = Math.max(radius - y, 0, y - (1 - radius));
            inside = dx * dx + dy * dy <= radius * radius;
          }
          if (inside) {
            bg++;
            if (inPaw(x, y, scale)) paw++;
          }
        }
      }
      const n = ss * ss;
      const t = (px + py) / (2 * size);
      const base = FROM.map((c, i) => lerp(c, TO[i], t));
      const k = bg ? paw / bg : 0;
      const rgb = base.map((c) => Math.round(lerp(c, 255, k)));
      const i = (py * size + px) * 4;
      out[i] = rgb[0];
      out[i + 1] = rgb[1];
      out[i + 2] = rgb[2];
      out[i + 3] = Math.round((bg / n) * 255);
    }
  }
  return png(size, out);
}

const dir = new URL('../web/icons/', import.meta.url);
mkdirSync(dir, { recursive: true });
writeFileSync(new URL('icon-192.png', dir), draw(192, { rounded: true, scale: 0.9 }));
writeFileSync(new URL('icon-512.png', dir), draw(512, { rounded: true, scale: 0.9 }));
writeFileSync(new URL('maskable-512.png', dir), draw(512, { rounded: false, scale: 0.7 }));
writeFileSync(new URL('apple-touch-icon.png', dir), draw(180, { rounded: false, scale: 0.75 }));
console.log('icons written');
