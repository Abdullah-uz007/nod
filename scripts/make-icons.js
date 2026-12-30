'use strict';

// Draws Nod's app and tray icons from code (npm run icons) and writes them to assets/.
// No image libraries: shapes are signed distance fields, PNGs are encoded with Node's zlib.

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const OUT = path.join(__dirname, '..', 'assets');

// ---------- PNG ----------

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width, height, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0;
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- shapes (distances in design units; negative = inside) ----------

function roundRect(px, py, cx, cy, hw, hh, r) {
  const qx = Math.abs(px - cx) - (hw - r);
  const qy = Math.abs(py - cy) - (hh - r);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

function segment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h);
}

function polyline(px, py, points, radius) {
  let d = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    d = Math.min(d, segment(px, py, points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]));
  }
  return d - radius;
}

function circle(px, py, cx, cy, r) {
  return Math.hypot(px - cx, py - cy) - r;
}

const clamp01 = (v) => Math.max(0, Math.min(1, v));

/** Pixel coverage from a distance, with a one-pixel anti-aliased edge. */
function cover(distance, unitsPerPixel) {
  return clamp01(0.5 - distance / unitsPerPixel);
}

// ---------- colour ----------

function srgbToLinear(c) {
  c /= 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(c) {
  const v = c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055;
  return Math.round(clamp01(v) * 255);
}

function hexToOklab(hex) {
  const n = parseInt(hex.slice(1), 16);
  const r = srgbToLinear((n >> 16) & 255);
  const g = srgbToLinear((n >> 8) & 255);
  const b = srgbToLinear(n & 255);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToRgb([L, A, B]) {
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    linearToSrgb(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

function mixOklab(a, b, t) {
  return oklabToRgb([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
}

// ---------- canvas ----------

class Canvas {
  constructor(size) {
    this.size = size;
    this.px = new Float64Array(size * size * 4); // premultiplied RGBA, 0..1
  }

  /** Paints `colorAt(u, v)` -> [r,g,b] (0..255) with `alphaAt(u, v)` coverage, in design units 0..design. */
  paint(design, alphaAt, colorAt) {
    const unit = design / this.size;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const u = (x + 0.5) * unit;
        const v = (y + 0.5) * unit;
        const a = alphaAt(u, v, unit);
        if (a <= 0) continue;
        const [r, g, b] = typeof colorAt === 'function' ? colorAt(u, v) : colorAt;
        const i = (y * this.size + x) * 4;
        const keep = 1 - a;
        this.px[i] = (r / 255) * a + this.px[i] * keep;
        this.px[i + 1] = (g / 255) * a + this.px[i + 1] * keep;
        this.px[i + 2] = (b / 255) * a + this.px[i + 2] * keep;
        this.px[i + 3] = a + this.px[i + 3] * keep;
      }
    }
  }

  /** Multiplies existing alpha by `keepAt(u, v)` (used to knock shapes out). */
  erase(design, keepAt) {
    const unit = design / this.size;
    for (let y = 0; y < this.size; y++) {
      for (let x = 0; x < this.size; x++) {
        const k = keepAt((x + 0.5) * unit, (y + 0.5) * unit, unit);
        const i = (y * this.size + x) * 4;
        for (let c = 0; c < 4; c++) this.px[i + c] *= k;
      }
    }
  }

  png() {
    const out = Buffer.alloc(this.size * this.size * 4);
    for (let i = 0; i < this.size * this.size; i++) {
      const a = this.px[i * 4 + 3];
      out[i * 4 + 3] = Math.round(clamp01(a) * 255);
      for (let c = 0; c < 3; c++) out[i * 4 + c] = a > 0 ? Math.round(clamp01(this.px[i * 4 + c] / a) * 255) : 0;
    }
    return encodePng(this.size, this.size, out);
  }
}

// ---------- app icon (1024 design units) ----------

const CORAL = hexToOklab('#ff7d5c');
const VIOLET = hexToOklab('#6b6bff');
const CHECK = [
  [318, 540],
  [452, 672],
  [712, 384],
];

function appIcon(size) {
  const c = new Canvas(size);
  const D = 1024;
  const box = (u, v) => roundRect(u, v, 512, 512, 412, 412, 186);
  // soft drop shadow under the tile
  c.paint(D, (u, v) => 0.28 * clamp01(1 - (roundRect(u, v, 512, 530, 412, 412, 186) + 4) / 40), [8, 6, 20]);
  // gradient tile
  c.paint(
    D,
    (u, v, unit) => cover(box(u, v), unit),
    (u, v) => mixOklab(CORAL, VIOLET, clamp01((u + v - 200) / 1648)),
  );
  // light from above
  c.paint(D, (u, v, unit) => cover(box(u, v), unit) * 0.16 * clamp01(1 - (v - 100) / 520), [255, 255, 255]);
  // inner edge highlight
  c.paint(D, (u, v, unit) => cover(Math.abs(box(u, v) + 3) - 3, unit) * 0.22 * clamp01(1 - (v - 100) / 700), [255, 255, 255]);
  // check shadow, then the check
  c.paint(D, (u, v) => 0.22 * clamp01(1 - (polyline(u, v - 14, CHECK, 52) + 2) / 34), [40, 16, 70]);
  c.paint(D, (u, v, unit) => cover(polyline(u, v, CHECK, 52), unit), [255, 255, 255]);
  return c.png();
}

// ---------- tray glyphs (16 design units) ----------

const TRAY_CHECK = [
  [4.9, 8.25],
  [7.05, 10.35],
  [11.15, 5.75],
];

function trayGlyph(size, color, variant) {
  const c = new Canvas(size);
  const D = 16;
  const tile = (u, v) => roundRect(u, v, 8, 8, 6.6, 6.6, 3.4);
  if (variant === 'paused') {
    // outlined tile with pause bars
    c.paint(D, (u, v, unit) => cover(Math.abs(tile(u, v) + 0.7) - 0.7, unit), color);
    c.paint(D, (u, v, unit) => cover(Math.min(segment(u, v, 6.4, 5.8, 6.4, 10.2), segment(u, v, 9.6, 5.8, 9.6, 10.2)) - 0.85, unit), color);
    return c.png();
  }
  c.paint(D, (u, v, unit) => cover(tile(u, v), unit), color);
  if (variant === 'stopped') {
    c.erase(D, (u, v, unit) => 1 - cover(roundRect(u, v, 8, 8, 2.6, 2.6, 0.7), unit));
    return c.png();
  }
  c.erase(D, (u, v, unit) => 1 - cover(polyline(u, v, TRAY_CHECK, 0.98), unit));
  if (variant === 'alert') {
    c.erase(D, (u, v, unit) => 1 - cover(circle(u, v, 13.1, 2.9, 3.9), unit));
    c.paint(D, (u, v, unit) => cover(circle(u, v, 13.1, 2.9, 2.7), unit), [255, 122, 69]);
  }
  return c.png();
}

// ---------- write ----------

function write(rel, buf) {
  const file = path.join(OUT, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buf);
  console.log(`wrote assets/${rel}`);
}

write('icon.png', appIcon(1024));
write('icon-256.png', appIcon(256));

const SCALES = [
  ['', 16],
  ['@1.25x', 20],
  ['@1.5x', 24],
  ['@2x', 32],
];
const RED = [240, 75, 60];
for (const variant of ['normal', 'alert', 'paused', 'stopped']) {
  const suffix = variant === 'normal' ? '' : `-${variant}`;
  for (const [scale, px] of SCALES) {
    write(`tray/tray-white${suffix}${scale}.png`, trayGlyph(px, variant === 'stopped' ? RED : [255, 255, 255], variant));
    write(`tray/tray-black${suffix}${scale}.png`, trayGlyph(px, variant === 'stopped' ? RED : [28, 28, 32], variant));
  }
  // macOS template images: black + alpha, tinted by the system. ("Template" must end the name.)
  if (variant !== 'alert') {
    const name = { normal: 'trayTemplate', paused: 'trayPausedTemplate', stopped: 'trayStoppedTemplate' }[variant];
    write(`tray/${name}.png`, trayGlyph(16, [0, 0, 0], variant));
    write(`tray/${name}@2x.png`, trayGlyph(32, [0, 0, 0], variant));
  }
}
