import * as fs from "node:fs";
import * as zlib from "node:zlib";

// Deterministic PRNG mulberry32
function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SS = 2;
const OUT = 1024;
const W = OUT * SS;
const H = OUT * SS;

type RGBA = [number, number, number, number];

const buf = new Uint8Array(W * H * 4);

function setPx(x: number, y: number, r: number, g: number, b: number, a: number) {
  if (x < 0 || x >= W || y < 0 || y >= H) return;
  const i = (y * W + x) * 4;
  if (a >= 255) {
    buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
  } else if (a > 0) {
    const alpha = a / 255;
    const inv = 1 - alpha;
    buf[i] = Math.round(r * alpha + buf[i] * inv);
    buf[i + 1] = Math.round(g * alpha + buf[i + 1] * inv);
    buf[i + 2] = Math.round(b * alpha + buf[i + 2] * inv);
    buf[i + 3] = 255;
  }
}

function fillRect(x0: number, y0: number, w: number, h: number, c: RGBA) {
  const [r, g, b, a] = c;
  for (let y = Math.floor(y0); y < Math.floor(y0 + h); y++) {
    for (let x = Math.floor(x0); x < Math.floor(x0 + w); x++) setPx(x, y, r, g, b, a);
  }
}

function fillEllipse(cx: number, cy: number, rx: number, ry: number, c: RGBA) {
  const [r, g, b, a] = c;
  const x0 = Math.floor(cx - rx), x1 = Math.ceil(cx + rx);
  const y0 = Math.floor(cy - ry), y1 = Math.ceil(cy + ry);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      if (dx * dx + dy * dy <= 1) setPx(x, y, r, g, b, a);
    }
  }
}

function fillCircle(cx: number, cy: number, rad: number, c: RGBA) {
  fillEllipse(cx, cy, rad, rad, c);
}

function fillRoundedRect(x: number, y: number, w: number, h: number, rad: number, c: RGBA) {
  const [r, g, b, a] = c;
  for (let yy = Math.floor(y); yy < Math.floor(y + h); yy++) {
    for (let xx = Math.floor(x); xx < Math.floor(x + w); xx++) {
      let inside = true;
      const corners: [number, number][] = [
        [x + rad, y + rad], [x + w - rad, y + rad],
        [x + rad, y + h - rad], [x + w - rad, y + h - rad],
      ];
      // check rounded corners
      if (xx < x + rad && yy < y + rad) {
        const dx = xx - corners[0][0], dy = yy - corners[0][1];
        if (dx * dx + dy * dy > rad * rad) inside = false;
      } else if (xx >= x + w - rad && yy < y + rad) {
        const dx = xx - corners[1][0], dy = yy - corners[1][1];
        if (dx * dx + dy * dy > rad * rad) inside = false;
      } else if (xx < x + rad && yy >= y + h - rad) {
        const dx = xx - corners[2][0], dy = yy - corners[2][1];
        if (dx * dx + dy * dy > rad * rad) inside = false;
      } else if (xx >= x + w - rad && yy >= y + h - rad) {
        const dx = xx - corners[3][0], dy = yy - corners[3][1];
        if (dx * dx + dy * dy > rad * rad) inside = false;
      }
      if (inside) setPx(xx, yy, r, g, b, a);
    }
  }
}

function strokeEllipse(cx: number, cy: number, rx: number, ry: number, thick: number, c: RGBA) {
  const x0 = Math.floor(cx - rx - thick), x1 = Math.ceil(cx + rx + thick);
  const y0 = Math.floor(cy - ry - thick), y1 = Math.ceil(cy + ry + thick);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      const d = Math.sqrt(dx * dx + dy * dy);
      const t = thick / Math.max(rx, ry);
      if (Math.abs(d - 1) <= t) setPx(x, y, c[0], c[1], c[2], c[3]);
    }
  }
}

function fillPolygon(pts: [number, number][], c: RGBA) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
  for (let y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
    for (let x = Math.floor(minX); x <= Math.ceil(maxX); x++) {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
        if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      if (inside) setPx(x, y, c[0], c[1], c[2], c[3]);
    }
  }
}

function thickLine(x0: number, y0: number, x1: number, y1: number, thick: number, c: RGBA) {
  const steps = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2));
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    fillCircle(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, thick / 2, c);
  }
}

function heart(cx: number, cy: number, size: number, c: RGBA) {
  // two circles + triangle
  fillCircle(cx - size * 0.32, cy - size * 0.12, size * 0.38, c);
  fillCircle(cx + size * 0.32, cy - size * 0.12, size * 0.38, c);
  fillPolygon([
    [cx - size * 0.68, cy - size * 0.05],
    [cx + size * 0.68, cy - size * 0.05],
    [cx, cy + size * 0.85],
  ], c);
}

function star(cx: number, cy: number, r: number, c: RGBA) {
  const pts: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    const rad = i % 2 === 0 ? r : r * 0.42;
    const ang = (Math.PI / 5) * i - Math.PI / 2;
    pts.push([cx + Math.cos(ang) * rad, cy + Math.sin(ang) * rad]);
  }
  fillPolygon(pts, c);
}

// ---------- colors ----------
const CREAM: RGBA = [253, 243, 224, 255];
const WALL_TOP: RGBA = [250, 232, 200, 255];
const WALL_BOT: RGBA = [238, 210, 168, 255];
const AMBER: RGBA = [255, 190, 100, 255];
const AMBER2: RGBA = [255, 214, 140, 255];
const WOOD: RGBA = [196, 144, 96, 255];
const WOOD_D: RGBA = [168, 116, 72, 255];
const TEAL: RGBA = [94, 180, 172, 255];
const TEAL_D: RGBA = [66, 146, 140, 255];
const BROWN: RGBA = [74, 52, 40, 255];
const DARK: RGBA = [45, 36, 36, 255];
const WHITE: RGBA = [255, 255, 255, 255];
const PINK: RGBA = [255, 170, 170, 180];
const COFFEE: RGBA = [110, 68, 42, 255];

// ---------- background gradient ----------
for (let y = 0; y < H; y++) {
  const t = y / H;
  const r = Math.round(WALL_TOP[0] * (1 - t) + WALL_BOT[0] * t);
  const g = Math.round(WALL_TOP[1] * (1 - t) + WALL_BOT[1] * t);
  const b = Math.round(WALL_TOP[2] * (1 - t) + WALL_BOT[2] * t);
  for (let x = 0; x < W; x++) setPx(x, y, r, g, b, 255);
}

// window glow
fillEllipse(1024, 780, 620, 520, [255, 205, 120, 255]);
fillEllipse(1024, 780, 540, 450, AMBER2);
fillEllipse(1024, 780, 460, 380, [255, 226, 165, 255]);
strokeEllipse(1024, 780, 620, 520, 18, [150, 104, 64, 255]);
// window cross
fillRect(1008, 280, 32, 1000, [150, 104, 64, 255]);
fillRect(430, 760, 1188, 32, [150, 104, 64, 255]);

// floor
fillRect(0, 1380, W, H - 1380, WOOD);
for (let i = 0; i < 6; i++) {
  const y = 1380 + i * 110;
  fillRect(0, y, W, 8, WOOD_D);
}
fillRect(0, 1372, W, 14, [140, 92, 56, 255]);

// rug
fillEllipse(1024, 1760, 560, 180, [232, 180, 140, 255]);
fillEllipse(1024, 1760, 480, 140, [244, 200, 160, 255]);
fillEllipse(1024, 1760, 380, 105, [252, 222, 188, 255]);

// menu board
fillRoundedRect(140, 280, 340, 260, 28, [96, 66, 48, 255]);
fillRoundedRect(158, 298, 304, 224, 20, [120, 86, 60, 255]);
fillRoundedRect(180, 330, 260, 22, 10, [255, 232, 190, 220]);
fillRoundedRect(180, 375, 200, 18, 9, [255, 232, 190, 180]);
fillRoundedRect(180, 415, 240, 18, 9, [255, 232, 190, 180]);
fillRoundedRect(180, 455, 170, 18, 9, [255, 232, 190, 180]);
heart(310, 500, 26, [255, 200, 170, 230]);

// plant left
fillRoundedRect(150, 1420, 200, 170, 24, [180, 110, 78, 255]);
fillRect(140, 1400, 220, 36, [160, 96, 66, 255]);
fillEllipse(250, 1320, 95, 130, [92, 168, 110, 255]);
fillEllipse(190, 1360, 70, 95, [110, 186, 126, 255]);
fillEllipse(315, 1365, 68, 90, [82, 152, 100, 255]);

// plate with biscuit right
fillEllipse(1720, 1680, 200, 62, [255, 250, 240, 255]);
fillEllipse(1720, 1672, 170, 50, [240, 226, 204, 255]);
fillCircle(1685, 1645, 52, [210, 160, 102, 255]);
fillCircle(1760, 1640, 46, [200, 148, 92, 255]);

// coffee beans
const beanSpots: [number, number][] = [[560, 1860], [640, 1900], [1440, 1880], [1520, 1840], [480, 1800]];
for (const [bx, by] of beanSpots) {
  fillEllipse(bx, by, 30, 20, COFFEE);
  thickLine(bx - 18, by, bx + 18, by, 5, [80, 48, 28, 255]);
}

// ---------- robot shadow ----------
fillEllipse(1024, 1765, 400, 85, [120, 80, 50, 70]);

// ---------- robot body ----------
const CX = 1024;
// body
fillRoundedRect(CX - 330, 1080, 660, 560, 180, CREAM);
fillRoundedRect(CX - 330, 1080, 660, 560, 180, [255, 255, 255, 0]);
// belly teal panel
fillRoundedRect(CX - 200, 1240, 400, 300, 90, TEAL);
fillRoundedRect(CX - 170, 1270, 340, 240, 70, [120, 200, 190, 255]);
// feet
fillEllipse(CX - 170, 1665, 120, 55, TEAL_D);
fillEllipse(CX + 170, 1665, 120, 55, TEAL_D);
fillEllipse(CX - 170, 1652, 100, 42, TEAL);
fillEllipse(CX + 170, 1652, 100, 42, TEAL);

// arms
fillEllipse(CX - 330, 1300, 85, 150, CREAM);
fillEllipse(CX + 330, 1300, 85, 150, CREAM);
fillCircle(CX - 300, 1435, 55, TEAL);
fillCircle(CX + 300, 1435, 55, TEAL);

// head
fillRoundedRect(CX - 400, 420, 800, 700, 260, CREAM);
// face panel
fillRoundedRect(CX - 320, 520, 640, 480, 180, [255, 248, 236, 255]);

// headphone ears
fillRoundedRect(CX - 445, 700, 90, 220, 45, TEAL);
fillRoundedRect(CX + 355, 700, 90, 220, 45, TEAL);
fillRoundedRect(CX - 430, 730, 60, 160, 30, TEAL_D);
fillRoundedRect(CX + 370, 730, 60, 160, 30, TEAL_D);
// headband
for (let a = 0; a <= Math.PI; a += 0.02) {
  const hx = CX + Math.cos(Math.PI - a) * 380;
  const hy = 720 - Math.sin(a) * 330;
  fillCircle(hx, hy, 26, TEAL);
}

// antenna
thickLine(CX, 440, CX, 300, 22, TEAL_D);
fillCircle(CX, 300, 22, TEAL_D);
heart(CX, 235, 70, [255, 130, 130, 255]);
heart(CX, 228, 52, [255, 160, 150, 255]);

// face: eyes
fillEllipse(CX - 150, 740, 62, 88, DARK);
fillEllipse(CX + 150, 740, 62, 88, DARK);
fillCircle(CX - 128, 705, 20, WHITE);
fillCircle(CX + 172, 705, 20, WHITE);
fillCircle(CX - 165, 770, 10, [255, 255, 255, 200]);
fillCircle(CX + 135, 770, 10, [255, 255, 255, 200]);
// brows
thickLine(CX - 205, 615, CX - 95, 600, 14, BROWN);
thickLine(CX + 95, 600, CX + 205, 615, 14, BROWN);
// blush
fillEllipse(CX - 235, 835, 62, 34, PINK);
fillEllipse(CX + 235, 835, 62, 34, PINK);
// mouth smile open
fillEllipse(CX, 865, 52, 36, [120, 60, 50, 255]);
fillEllipse(CX, 855, 52, 30, [255, 248, 236, 255]);
fillEllipse(CX, 880, 30, 14, [255, 140, 140, 255]);

// cup held in front
fillRoundedRect(CX - 170, 1330, 340, 240, 50, WHITE);
fillRoundedRect(CX - 170, 1330, 340, 60, 50, [240, 240, 240, 255]);
fillEllipse(CX, 1375, 150, 42, COFFEE);
heart(CX, 1368, 34, [255, 240, 220, 255]);
// cup handle
strokeEllipse(CX + 195, 1450, 55, 70, 20, WHITE);
// hands over cup
fillCircle(CX - 165, 1445, 48, CREAM);
fillCircle(CX + 165, 1445, 48, CREAM);
fillCircle(CX - 165, 1445, 34, [255, 248, 236, 255]);
fillCircle(CX + 165, 1445, 34, [255, 248, 236, 255]);
// steam hearts
heart(CX - 70, 1240, 26, [255, 255, 255, 190]);
heart(CX + 60, 1185, 20, [255, 255, 255, 160]);
heart(CX + 10, 1105, 15, [255, 255, 255, 130]);

// sparkles
star(480, 520, 34, [255, 220, 130, 230]);
star(1580, 480, 28, [255, 220, 130, 220]);
star(1660, 900, 22, [255, 210, 120, 200]);
star(420, 980, 20, [255, 210, 120, 190]);
star(1520, 1120, 16, [255, 225, 150, 180]);

// soft outline accents (thin)
strokeEllipse(CX, 770, 400, 350, 6, [150, 110, 80, 90]);

// --- polish pass: saucer, highlights, extra warmth ---
// saucer under cup
fillEllipse(CX, 1585, 230, 34, [245, 238, 228, 255]);
fillEllipse(CX, 1578, 200, 28, [255, 252, 248, 255]);
// cheek shine
fillCircle(CX - 250, 825, 8, [255, 255, 255, 160]);
fillCircle(CX + 250, 825, 8, [255, 255, 255, 160]);
// head highlight
fillEllipse(CX - 190, 560, 110, 55, [255, 255, 255, 90]);
// body buttons
fillCircle(CX, 1505, 16, [255, 210, 120, 255]);
fillCircle(CX, 1555, 12, [255, 170, 140, 255]);
// warm vignette corners (soft)
fillEllipse(0, 0, 700, 700, [255, 190, 110, 28]);
fillEllipse(W, 0, 700, 700, [255, 190, 110, 28]);
fillEllipse(0, H, 800, 500, [120, 70, 40, 22]);
fillEllipse(W, H, 800, 500, [120, 70, 40, 22]);
// extra tiny sparkles
star(700, 380, 14, [255, 230, 160, 170]);
star(1340, 380, 12, [255, 230, 160, 160]);
star(620, 1140, 12, [255, 225, 150, 150]);
star(1430, 1280, 14, [255, 225, 150, 150]);

// ---------- downsample ----------
const out = new Uint8Array(OUT * OUT * 4);
for (let y = 0; y < OUT; y++) {
  for (let x = 0; x < OUT; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < SS; dy++) {
      for (let dx = 0; dx < SS; dx++) {
        const i = ((y * SS + dy) * W + (x * SS + dx)) * 4;
        r += buf[i]; g += buf[i + 1]; b += buf[i + 2];
      }
    }
    const n = SS * SS;
    const o = (y * OUT + x) * 4;
    out[o] = Math.round(r / n);
    out[o + 1] = Math.round(g / n);
    out[o + 2] = Math.round(b / n);
    out[o + 3] = 255;
  }
}

// ---------- PNG encoder ----------
const crcTable: number[] = [];
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  crcTable[n] = c >>> 0;
}
function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = crcTable[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Uint8Array): Uint8Array {
  const len = new Uint8Array(4);
  const dv = new DataView(len.buffer);
  dv.setUint32(0, data.length);
  const typeBytes = new TextEncoder().encode(type);
  const crcData = new Uint8Array(typeBytes.length + data.length);
  crcData.set(typeBytes, 0); crcData.set(data, typeBytes.length);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(crcData));
  const outChunk = new Uint8Array(4 + 4 + data.length + 4);
  outChunk.set(len, 0); outChunk.set(typeBytes, 4); outChunk.set(data, 8); outChunk.set(crc, 8 + data.length);
  return outChunk;
}

const raw = new Uint8Array(OUT * (1 + OUT * 4));
for (let y = 0; y < OUT; y++) {
  raw[y * (1 + OUT * 4)] = 0;
  raw.set(out.subarray(y * OUT * 4, (y + 1) * OUT * 4), y * (1 + OUT * 4) + 1);
}
const idat = zlib.deflateSync(Buffer.from(raw), { level: 9 });

const ihdr = new Uint8Array(13);
{
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, OUT); dv.setUint32(4, OUT);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
}
const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
const png = Buffer.concat([
  Buffer.from(sig),
  Buffer.from(chunk("IHDR", ihdr)),
  Buffer.from(chunk("IDAT", new Uint8Array(idat))),
  Buffer.from(chunk("IEND", new Uint8Array(0))),
]);

fs.mkdirSync("/output", { recursive: true });
fs.writeFileSync("/output/entry.png", png);
console.log("wrote /output/entry.png", png.length, "bytes");
