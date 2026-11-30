// Cutest Dog Picture Showdown — a cute golden-retriever puppy portrait,
// painted pixel by pixel in pure TypeScript (Node builtins only).
// No file reads, no network, no environment, no Date/Math.random.
// Deterministic: same bytes on every run. Writes /output/entry.png.

import * as fs from "node:fs";
import * as zlib from "node:zlib";
import * as path from "node:path";

const W = 1024;
const H = 1024;
const SS = 2; // supersampling factor
const BW = W * SS;
const BH = H * SS;

const buf = new Uint8Array(BW * BH * 3);

type RGB = [number, number, number];

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function mix(c1: RGB, c2: RGB, t: number): RGB {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

// Deterministic PRNG (mulberry32) with a fixed seed.
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261201);

// ---- low-level pixel blending (buffer coords) ----
function blendPx(sx: number, sy: number, c: RGB, a: number): void {
  if (sx < 0 || sy < 0 || sx >= BW || sy >= BH || a <= 0) return;
  const i = (sy * BW + sx) * 3;
  if (a >= 1) {
    buf[i] = c[0];
    buf[i + 1] = c[1];
    buf[i + 2] = c[2];
  } else {
    buf[i] = Math.round(buf[i] * (1 - a) + c[0] * a);
    buf[i + 1] = Math.round(buf[i + 1] * (1 - a) + c[1] * a);
    buf[i + 2] = Math.round(buf[i + 2] * (1 - a) + c[2] * a);
  }
}

// ---- shapes (coordinates in 1024-space, soft antialiased edges) ----
function ellipse(
  cx: number, cy: number, rx: number, ry: number,
  c: RGB, alpha: number = 1, soft: number = 1.6, rotDeg: number = 0,
): void {
  const rot = (rotDeg * Math.PI) / 180;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const x0 = Math.max(0, Math.floor((cx - rx - ry - soft) * SS));
  const x1 = Math.min(BW - 1, Math.ceil((cx + rx + ry + soft) * SS));
  const y0 = Math.max(0, Math.floor((cy - rx - ry - soft) * SS));
  const y1 = Math.min(BH - 1, Math.ceil((cy + rx + ry + soft) * SS));
  const softN = soft / Math.min(rx, ry);
  for (let sy = y0; sy <= y1; sy++) {
    const y = (sy + 0.5) / SS - cy;
    for (let sx = x0; sx <= x1; sx++) {
      const x = (sx + 0.5) / SS - cx;
      const px = x * cos + y * sin;
      const py = -x * sin + y * cos;
      const d = (px * px) / (rx * rx) + (py * py) / (ry * ry);
      if (d > 1 + softN * 2) continue;
      const cov = 1 - smoothstep(1 - softN, 1 + softN, d);
      if (cov > 0) blendPx(sx, sy, c, alpha * cov);
    }
  }
}

function circle(cx: number, cy: number, r: number, c: RGB, alpha: number = 1): void {
  ellipse(cx, cy, r, r, c, alpha);
}

function distToSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - x1) * dx + (py - y1) * dy) / len2;
  t = clamp(t, 0, 1);
  const qx = x1 + t * dx - px;
  const qy = y1 + t * dy - py;
  return Math.sqrt(qx * qx + qy * qy);
}

function pointInPoly(x: number, y: number, pts: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0], yi = pts[i][1];
    const xj = pts[j][0], yj = pts[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function polygon(pts: number[][], c: RGB, alpha: number = 1, soft: number = 1.4): void {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of pts) {
    minX = Math.min(minX, p[0]);
    minY = Math.min(minY, p[1]);
    maxX = Math.max(maxX, p[0]);
    maxY = Math.max(maxY, p[1]);
  }
  const x0 = Math.max(0, Math.floor((minX - soft) * SS));
  const x1 = Math.min(BW - 1, Math.ceil((maxX + soft) * SS));
  const y0 = Math.max(0, Math.floor((minY - soft) * SS));
  const y1 = Math.min(BH - 1, Math.ceil((maxY + soft) * SS));
  for (let sy = y0; sy <= y1; sy++) {
    const y = (sy + 0.5) / SS;
    for (let sx = x0; sx <= x1; sx++) {
      const x = (sx + 0.5) / SS;
      let dEdge = Infinity;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        dEdge = Math.min(dEdge, distToSeg(x, y, pts[j][0], pts[j][1], pts[i][0], pts[i][1]));
      }
      const inside = pointInPoly(x, y, pts);
      if (!inside && dEdge > soft + 1) continue;
      const cov = inside
        ? clamp(0.5 + dEdge / soft, 0, 1)
        : clamp(0.5 - dEdge / soft, 0, 1);
      if (cov > 0) blendPx(sx, sy, c, alpha * cov);
    }
  }
}

// Thick line drawn as a chain of circles.
function thickLine(x1: number, y1: number, x2: number, y2: number, w: number, c: RGB, alpha: number = 1): void {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const steps = Math.max(1, Math.ceil(len / 0.6));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    circle(lerp(x1, x2, t), lerp(y1, y2, t), w / 2, c, alpha);
  }
}

// ---- palette ----
const SKY_TOP: RGB = [255, 246, 220];
const SKY_MID: RGB = [255, 227, 184];
const SKY_LOW: RGB = [255, 210, 160];
const SUN_CORE: RGB = [255, 250, 214];
const SUN_GLOW: RGB = [255, 233, 168];
const CLOUD: RGB = [255, 255, 255];
const GRASS_TOP: RGB = [140, 193, 82];
const GRASS_BOT: RGB = [94, 155, 62];
const BLADE: RGB = [78, 138, 51];
const FUR: RGB = [233, 169, 75];
const FUR_DARK: RGB = [199, 128, 44];
const FUR_LIGHT: RGB = [246, 200, 119];
const CREAM: RGB = [251, 238, 211];
const MUZZLE: RGB = [253, 243, 220];
const DARK: RGB = [46, 31, 22];
const NOSE: RGB = [58, 42, 34];
const TONGUE: RGB = [242, 139, 160];
const TONGUE_DARK: RGB = [226, 110, 138];
const MOUTH: RGB = [107, 45, 43];
const BLUSH: RGB = [246, 168, 160];
const BANDANA: RGB = [217, 56, 43];
const BANDANA_DARK: RGB = [183, 40, 30];
const WHITE: RGB = [255, 255, 255];
const BUTTERFLY: RGB = [255, 217, 77];
const BUTTERFLY_DARK: RGB = [240, 180, 40];

// ---- background: warm morning sky ----
for (let sy = 0; sy < BH; sy++) {
  const y = sy / SS;
  let c: RGB;
  if (y < 380) c = mix(SKY_TOP, SKY_MID, y / 380);
  else if (y < 740) c = mix(SKY_MID, SKY_LOW, (y - 380) / 360);
  else c = SKY_LOW;
  for (let sx = 0; sx < BW; sx++) {
    const i = (sy * BW + sx) * 3;
    buf[i] = c[0];
    buf[i + 1] = c[1];
    buf[i + 2] = c[2];
  }
}

// Soft sun glow, upper left.
for (let r = 260; r > 0; r -= 4) {
  const t = 1 - r / 260;
  circle(178, 148, r, mix(SUN_GLOW, SUN_CORE, t * t), 0.10 + 0.30 * t);
}
circle(178, 148, 62, SUN_CORE, 1);
circle(178, 148, 44, [255, 255, 240], 1);

// Soft white clouds.
function cloud(cx: number, cy: number, s: number): void {
  ellipse(cx, cy, 95 * s, 30 * s, CLOUD, 0.95);
  ellipse(cx - 58 * s, cy + 10 * s, 58 * s, 22 * s, CLOUD, 0.95);
  ellipse(cx + 60 * s, cy + 12 * s, 62 * s, 22 * s, CLOUD, 0.95);
  ellipse(cx + 8 * s, cy - 16 * s, 52 * s, 24 * s, CLOUD, 0.95);
}
cloud(830, 180, 1.0);
cloud(180, 330, 0.75);
cloud(880, 420, 0.6);

// ---- grass band ----
for (let sy = Math.floor(740 * SS); sy < BH; sy++) {
  const y = sy / SS;
  const c = mix(GRASS_TOP, GRASS_BOT, clamp((y - 740) / 284, 0, 1));
  for (let sx = 0; sx < BW; sx++) {
    const i = (sy * BW + sx) * 3;
    buf[i] = c[0];
    buf[i + 1] = c[1];
    buf[i + 2] = c[2];
  }
}
// Grass blades (deterministic).
for (let i = 0; i < 90; i++) {
  const x = 20 + rand() * 984;
  const y = 752 + rand() * 260;
  const h = 14 + rand() * 22;
  const lean = (rand() - 0.5) * 14;
  polygon(
    [[x, y], [x + lean, y - h], [x + 5, y]],
    i % 3 === 0 ? BLADE : GRASS_TOP,
    0.9,
  );
}

// Daisies.
function daisy(cx: number, cy: number, s: number): void {
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3;
    ellipse(cx + Math.cos(a) * 9 * s, cy + Math.sin(a) * 9 * s, 6.5 * s, 4.5 * s, WHITE, 0.98, 1.2, (a * 180) / Math.PI);
  }
  circle(cx, cy, 5.5 * s, [255, 205, 60], 1);
}
daisy(150, 830, 1.0);
daisy(880, 850, 1.1);
daisy(250, 945, 0.9);
daisy(790, 950, 1.0);
daisy(920, 795, 0.85);
daisy(95, 905, 0.9);
daisy(640, 800, 0.8);

// ---- puppy ----
// Chest (cream), behind the head.
ellipse(512, 940, 340, 215, CREAM, 1);
// Floppy ears (darker gold), behind the head.
ellipse(268, 500, 96, 195, FUR_DARK, 1, 1.8, -18);
ellipse(756, 500, 96, 195, FUR_DARK, 1, 1.8, 18);
ellipse(268, 500, 62, 160, FUR, 0.55, 1.8, -18);
ellipse(756, 500, 62, 160, FUR, 0.55, 1.8, 18);
// Head.
ellipse(512, 470, 288, 268, FUR, 1);
// Fluffy cheeks.
ellipse(305, 620, 112, 92, FUR, 1);
ellipse(719, 620, 112, 92, FUR, 1);
ellipse(512, 470, 252, 232, FUR_LIGHT, 0.35);
// Forehead tuft.
ellipse(470, 235, 52, 30, FUR_LIGHT, 0.9, 1.8, -12);
ellipse(545, 232, 48, 28, FUR_LIGHT, 0.9, 1.8, 10);
// Muzzle.
ellipse(512, 585, 178, 108, MUZZLE, 1);
// Eyebrows (raised, cute).
ellipse(410, 372, 36, 11, FUR_DARK, 0.95, 1.6, -14);
ellipse(614, 372, 36, 11, FUR_DARK, 0.95, 1.6, 14);
// Eyes: big dark-brown circles, two white highlights each.
function eye(cx: number, cy: number): void {
  circle(cx, cy, 37, DARK, 1);
  circle(cx, cy, 30, [58, 38, 26], 1);
  circle(cx - 12, cy - 13, 11, WHITE, 1);
  circle(cx + 11, cy + 10, 5.5, WHITE, 0.95);
}
eye(410, 432);
eye(614, 432);
// Blush cheeks.
ellipse(348, 548, 44, 25, BLUSH, 0.55);
ellipse(676, 548, 44, 25, BLUSH, 0.55);
// Nose: big, dark, shiny.
ellipse(512, 548, 63, 43, NOSE, 1);
ellipse(492, 533, 17, 9, WHITE, 0.85, 1.4, -18);
ellipse(478, 556, 9, 6, [30, 20, 16], 0.9);
ellipse(546, 556, 9, 6, [30, 20, 16], 0.9);
// Open smiling mouth with tongue.
ellipse(512, 628, 80, 50, MOUTH, 1);
ellipse(512, 642, 50, 38, TONGUE, 1);
ellipse(498, 632, 12, 7, WHITE, 0.55, 1.2, -20);
ellipse(512, 660, 34, 20, TONGUE_DARK, 0.8);
thickLine(512, 628, 512, 664, 3, [190, 90, 110], 0.7);
// Smile creases from nose to mouth corners.
thickLine(470, 592, 448, 616, 3.5, [160, 100, 50], 0.55);
thickLine(554, 592, 576, 616, 3.5, [160, 100, 50], 0.55);

// ---- red polka-dot bandana ----
polygon([[338, 692], [686, 692], [700, 762], [324, 762]], BANDANA, 1);
circle(512, 742, 27, BANDANA_DARK, 1);
polygon([[482, 758], [542, 758], [512, 852]], BANDANA, 1);
const dots: number[][] = [
  [380, 718], [450, 712], [560, 712], [630, 718],
  [410, 745], [600, 745], [512, 722], [512, 800],
  [492, 770], [532, 770],
];
for (const d of dots) circle(d[0], d[1], 9, WHITE, 0.95);

// ---- front paws at the bottom edge, with toe lines ----
ellipse(405, 990, 98, 58, FUR_LIGHT, 1);
ellipse(619, 990, 98, 58, FUR_LIGHT, 1);
ellipse(405, 968, 80, 34, CREAM, 0.9);
ellipse(619, 968, 80, 34, CREAM, 0.9);
for (const px of [378, 405, 432]) thickLine(px, 962, px, 998, 3, [150, 100, 55], 0.6);
for (const px of [592, 619, 646]) thickLine(px, 962, px, 998, 3, [150, 100, 55], 0.6);

// ---- little yellow butterfly near the right ear ----
ellipse(792, 292, 26, 17, BUTTERFLY, 1, 1.4, -35);
ellipse(826, 292, 26, 17, BUTTERFLY, 1, 1.4, 35);
ellipse(792, 292, 14, 9, BUTTERFLY_DARK, 0.5, 1.2, -35);
ellipse(826, 292, 14, 9, BUTTERFLY_DARK, 0.5, 1.2, 35);
ellipse(809, 296, 5, 12, [90, 70, 50], 1);
thickLine(806, 286, 798, 268, 2, [90, 70, 50], 0.9);
thickLine(812, 286, 820, 268, 2, [90, 70, 50], 0.9);

// ---- soft vignette ----
for (let sy = 0; sy < BH; sy++) {
  const y = (sy + 0.5) / SS;
  for (let sx = 0; sx < BW; sx++) {
    const x = (sx + 0.5) / SS;
    const dx = (x - 512) / 512;
    const dy = (y - 512) / 512;
    const r = Math.sqrt(dx * dx + dy * dy);
    const dark = 0.16 * smoothstep(0.62, 1.05, r);
    if (dark > 0) {
      const i = (sy * BW + sx) * 3;
      buf[i] = Math.round(buf[i] * (1 - dark));
      buf[i + 1] = Math.round(buf[i + 1] * (1 - dark));
      buf[i + 2] = Math.round(buf[i + 2] * (1 - dark));
    }
  }
}

// ---- downsample 2x2 -> 1024x1024 ----
const rgb = new Uint8Array(W * H * 3);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const di = (y * W + x) * 3;
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < SS; dy++) {
      for (let dx = 0; dx < SS; dx++) {
        const si = (((y * SS + dy) * BW) + x * SS + dx) * 3;
        r += buf[si];
        g += buf[si + 1];
        b += buf[si + 2];
      }
    }
    rgb[di] = Math.round(r / 4);
    rgb[di + 1] = Math.round(g / 4);
    rgb[di + 2] = Math.round(b / 4);
  }
}

// ---- PNG encoder (own CRC32, per-row filter choice, zlib level 9) ----
const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  const crcData = new Uint8Array(4 + data.length);
  crcData.set(out.subarray(4, 8), 0);
  crcData.set(data, 4);
  dv.setUint32(8 + data.length, crc32(crcData));
  return out;
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function filterRow(type: number, row: Uint8Array, prev: Uint8Array | null): Uint8Array {
  const out = new Uint8Array(row.length);
  const bpp = 3;
  for (let i = 0; i < row.length; i++) {
    const a = i >= bpp ? row[i - bpp] : 0;
    const b = prev ? prev[i] : 0;
    const c = prev && i >= bpp ? prev[i - bpp] : 0;
    let v: number;
    if (type === 0) v = row[i];
    else if (type === 1) v = row[i] - a;
    else if (type === 2) v = row[i] - b;
    else if (type === 3) v = row[i] - Math.floor((a + b) / 2);
    else v = row[i] - paeth(a, b, c);
    out[i] = v & 0xff;
  }
  return out;
}
function encodePNG(): Uint8Array {
  const stride = W * 3;
  const raw = new Uint8Array(H * (stride + 1));
  let prev: Uint8Array | null = null;
  for (let y = 0; y < H; y++) {
    const row = rgb.subarray(y * stride, (y + 1) * stride);
    let bestType = 0;
    let bestScore = Infinity;
    let best: Uint8Array | null = null;
    for (let t = 0; t < 5; t++) {
      const f = filterRow(t, row, prev);
      let score = 0;
      for (let i = 0; i < f.length; i++) {
        const s = f[i] < 128 ? f[i] : f[i] - 256;
        score += s < 0 ? -s : s;
      }
      if (score < bestScore) {
        bestScore = score;
        bestType = t;
        best = f;
      }
    }
    raw[y * (stride + 1)] = bestType;
    raw.set(best!, y * (stride + 1) + 1);
    prev = row;
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, W);
  dv.setUint32(4, H);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const sig = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [sig, chunk("IHDR", ihdr), chunk("IDAT", idat), chunk("IEND", new Uint8Array(0))];
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const png = encodePNG();
const outDir = "/output";
fs.mkdirSync(outDir, { recursive: true });
const outPath = path.join(outDir, "entry.png");
fs.writeFileSync(outPath, png);
console.log(`${outPath} ${png.length} bytes`);
