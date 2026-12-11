// The Fridge at 3 A.M. — one deterministic PNG, drawn pixel by pixel.
// Pure Node (fs + zlib only): no dependencies, no network, no assets.
// The scene: inside an open fridge at night, the leftovers chair a secret
// meeting, the milk stands guard with a fork-spear, the cake (one slice
// missing) wears sunglasses and pretends nothing happened, eggs watch as
// the audience, a pickle keeps lookout, and downstairs the soda cans party
// while the ketchup sleeps through all of it.
import { mkdirSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";

const W = 1024;
const H = 1024;
const S = 2; // supersample factor; box-downscaled for anti-aliasing
const BW = W * S;
const BH = H * S;
const buf = new Uint8ClampedArray(BW * BH * 4);

type Col = [number, number, number, number];
const C = (hex: string, a = 255): Col => [
  parseInt(hex.slice(1, 3), 16),
  parseInt(hex.slice(3, 5), 16),
  parseInt(hex.slice(5, 7), 16),
  a,
];

const INK = C("#16233f");
const WHITE = C("#ffffff");

function blend(x: number, y: number, col: Col): void {
  if (x < 0 || y < 0 || x >= BW || y >= BH) return;
  const i = (y * BW + x) * 4;
  const a = col[3] / 255;
  buf[i] = col[0] * a + buf[i] * (1 - a);
  buf[i + 1] = col[1] * a + buf[i + 1] * (1 - a);
  buf[i + 2] = col[2] * a + buf[i + 2] * (1 - a);
  buf[i + 3] = 255;
}

// Fill every supersampled pixel in a bbox whose centre passes the test.
// Coordinates are given in final-image (1024) space.
function shape(
  x0: number, y0: number, x1: number, y1: number,
  test: (x: number, y: number) => boolean,
  col: Col,
): void {
  const ix0 = Math.max(0, Math.floor(x0 * S));
  const iy0 = Math.max(0, Math.floor(y0 * S));
  const ix1 = Math.min(BW - 1, Math.ceil(x1 * S));
  const iy1 = Math.min(BH - 1, Math.ceil(y1 * S));
  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      if (test((x + 0.5) / S, (y + 0.5) / S)) blend(x, y, col);
    }
  }
}

function rect(x: number, y: number, w: number, h: number, col: Col): void {
  shape(x, y, x + w, y + h, (px, py) => px >= x && px < x + w && py >= y && py < y + h, col);
}

function rrect(x: number, y: number, w: number, h: number, r: number, col: Col): void {
  shape(x, y, x + w, y + h, (px, py) => {
    const cx = Math.max(x + r, Math.min(px, x + w - r));
    const cy = Math.max(y + r, Math.min(py, y + h - r));
    return (px - cx) ** 2 + (py - cy) ** 2 <= r * r;
  }, col);
}

// Rounded rect with a bold ink outline (thumbnail readability).
function orect(x: number, y: number, w: number, h: number, r: number, col: Col, lw = 6): void {
  rrect(x - lw, y - lw, w + lw * 2, h + lw * 2, r + lw, INK);
  rrect(x, y, w, h, r, col);
}

function ellipse(cx: number, cy: number, rx: number, ry: number, col: Col): void {
  shape(cx - rx, cy - ry, cx + rx, cy + ry,
    (px, py) => ((px - cx) / rx) ** 2 + ((py - cy) / ry) ** 2 <= 1, col);
}

function oellipse(cx: number, cy: number, rx: number, ry: number, col: Col, lw = 6): void {
  ellipse(cx, cy, rx + lw, ry + lw, INK);
  ellipse(cx, cy, rx, ry, col);
}

function circle(cx: number, cy: number, r: number, col: Col): void {
  ellipse(cx, cy, r, r, col);
}

function ocircle(cx: number, cy: number, r: number, col: Col, lw = 5): void {
  circle(cx, cy, r + lw, INK);
  circle(cx, cy, r, col);
}

function poly(pts: Array<[number, number]>, col: Col): void {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  shape(Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys), (px, py) => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i];
      const [xj, yj] = pts[j];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }, col);
}

function line(x0: number, y0: number, x1: number, y1: number, w: number, col: Col): void {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy || 1;
  shape(Math.min(x0, x1) - w, Math.min(y0, y1) - w, Math.max(x0, x1) + w, Math.max(y0, y1) + w,
    (px, py) => {
      const t = Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / len2));
      return (px - (x0 + t * dx)) ** 2 + (py - (y0 + t * dy)) ** 2 <= (w / 2) ** 2;
    }, col);
}

// Outlined polygon: ink silhouette grown from the centroid, then the fill.
function opoly(pts: Array<[number, number]>, col: Col, grow = 7): void {
  const cx = pts.reduce((a, p) => a + p[0], 0) / pts.length;
  const cy = pts.reduce((a, p) => a + p[1], 0) / pts.length;
  poly(pts.map(([x, y]): [number, number] => {
    const d = Math.hypot(x - cx, y - cy) || 1;
    return [x + ((x - cx) / d) * grow, y + ((y - cy) / d) * grow];
  }), INK);
  poly(pts, col);
}

function arc(cx: number, cy: number, r: number, a0: number, a1: number, w: number, col: Col): void {
  shape(cx - r - w, cy - r - w, cx + r + w, cy + r + w, (px, py) => {
    const d = Math.hypot(px - cx, py - cy);
    if (Math.abs(d - r) > w / 2) return false;
    let a = Math.atan2(py - cy, px - cx);
    if (a < 0) a += Math.PI * 2;
    return a >= a0 && a <= a1;
  }, col);
}

function vgrad(x: number, y: number, w: number, h: number, top: Col, bot: Col): void {
  for (let row = 0; row < h; row++) {
    const t = row / Math.max(1, h - 1);
    rect(x, y + row, w, 1.05, [
      top[0] + (bot[0] - top[0]) * t,
      top[1] + (bot[1] - top[1]) * t,
      top[2] + (bot[2] - top[2]) * t,
      255,
    ]);
  }
}

function shadow(cx: number, cy: number, rx: number): void {
  ellipse(cx, cy, rx, rx * 0.16, C("#1c3a5e", 70));
}

// ---- tiny 5x7 bitmap font (labels + clock only; the joke is visual) ----
const FONT: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  C: ["01110", "10001", "10000", "10000", "10000", "10001", "01110"],
  D: ["11100", "10010", "10001", "10001", "10001", "10010", "11100"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  H: ["10001", "10001", "10001", "11111", "10001", "10001", "10001"],
  I: ["01110", "00100", "00100", "00100", "00100", "00100", "01110"],
  J: ["00111", "00010", "00010", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10101", "10001", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "10001", "11110", "10000", "10000", "10000"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "10001", "10001", "01110"],
  Z: ["11111", "00001", "00010", "00100", "01000", "10000", "11111"],
  "0": ["01110", "10001", "10011", "10101", "11001", "10001", "01110"],
  "3": ["11110", "00001", "00001", "01110", "00001", "00001", "11110"],
  ":": ["00000", "00100", "00100", "00000", "00100", "00100", "00000"],
  "!": ["00100", "00100", "00100", "00100", "00100", "00000", "00100"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

function text(str: string, cx: number, y: number, px: number, col: Col): void {
  const w = str.length * 6 * px - px;
  let x = cx - w / 2;
  for (const ch of str.toUpperCase()) {
    const glyph = FONT[ch] ?? FONT[" "];
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 5; c++) {
        if (glyph[r][c] === "1") rect(x + c * px, y + r * px, px * 0.92, px * 0.92, col);
      }
    }
    x += 6 * px;
  }
}

// ---- character helpers ----
function eyes(cx: number, cy: number, gap: number, r: number, lookX = 0, lookY = 0): void {
  for (const s of [-1, 1]) {
    ocircle(cx + s * gap, cy, r, WHITE, 4);
    circle(cx + s * gap + lookX, cy + lookY, r * 0.45, INK);
    circle(cx + s * gap + lookX + r * 0.16, cy + lookY - r * 0.18, r * 0.15, WHITE);
  }
}

function closedEyes(cx: number, cy: number, gap: number, r: number): void {
  for (const s of [-1, 1]) arc(cx + s * gap, cy - r * 0.4, r, Math.PI * 0.15, Math.PI * 0.85, 5, INK);
}

function smile(cx: number, cy: number, r: number): void {
  arc(cx, cy - r * 0.55, r, Math.PI * 0.18, Math.PI * 0.82, 6, INK);
}

function grin(cx: number, cy: number, w: number, h: number): void {
  // open laughing mouth
  shape(cx - w, cy - h, cx + w, cy + h, (px, py) =>
    ((px - cx) / w) ** 2 + ((py - cy) / h) ** 2 <= 1 && py >= cy - h * 0.25, C("#7c2d3e"));
  rect(cx - w * 0.8, cy - h * 0.25, w * 1.6, h * 0.42, WHITE);
  line(cx - w, cy - h * 0.25, cx + w, cy - h * 0.25, 6, INK);
}

function blush(cx: number, cy: number, gap: number): void {
  ellipse(cx - gap, cy, 15, 9, C("#ff9db0", 150));
  ellipse(cx + gap, cy, 15, 9, C("#ff9db0", 150));
}

function arm(x0: number, y0: number, x1: number, y1: number, col: Col = INK): void {
  line(x0, y0, x1, y1, 13, col);
  ocircle(x1, y1, 11, WHITE, 4);
}

function shoe(cx: number, cy: number, col: Col): void {
  oellipse(cx, cy, 26, 13, col, 5);
  rect(cx - 26, cy + 4, 52, 7, WHITE);
}

// deterministic pseudo-random for droplets / crumbs / stars
let seed = 300;
function rnd(): number {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
}

// ============================ THE SCENE ============================
// Dark kitchen at night.
vgrad(0, 0, W, H, C("#0a0f2b"), C("#1b2450"));
for (let i = 0; i < 70; i++) {
  const x = rnd() * W;
  const y = rnd() * 700;
  circle(x, y, 1.6 + rnd() * 2.2, C("#cfe4ff", 90 + rnd() * 120));
}
// floor tiles catching the fridge light
rect(0, 946, W, 78, C("#131a3d"));
for (let i = 0; i < 9; i++) line(i * 128, 946, i * 128 - 40, 1024, 4, C("#26336b"));
line(0, 946, W, 946, 5, C("#26336b"));
poly([[150, 946], [874, 946], [960, 1024], [64, 1024]], C("#9fd8f2", 46));

// Wall clock, top-left corner of the kitchen: 3:00.
ocircle(58, 72, 46, C("#f4f7ff"), 7);
for (let i = 0; i < 12; i++) {
  const a = (i / 12) * Math.PI * 2;
  circle(58 + Math.sin(a) * 35, 72 - Math.cos(a) * 35, i % 3 === 0 ? 5 : 3, INK);
}
line(58, 72, 58, 42, 8, INK); // minute hand up
line(58, 72, 86, 72, 10, C("#e63950")); // hour hand on 3
circle(58, 72, 7, INK);
// crescent moon through a little window, top-right
orect(918, 26, 86, 104, 10, C("#0d173f"), 6);
circle(962, 66, 24, C("#ffe9a3"));
circle(976, 56, 21, C("#0d173f"));
line(961, 26, 961, 130, 6, INK);
line(918, 78, 1004, 78, 6, INK);

// ---- fridge body ----
orect(118, 34, 788, 918, 38, C("#5f7fa6"), 8);
rrect(118, 34, 788, 918, 38, C("#ffffff", 0));
rect(140, 56, 744, 30, C("#7fa3c8")); // top sheen
// digital clock on the fridge brow
orect(432, 48, 160, 44, 10, C("#101c38"), 5);
text("3:00", 512, 57, 4.4, C("#7df0ff"));
// interior cavity
const IX = 168;
const IW = 688;
vgrad(IX, 104, IW, 824, C("#eaf9ff"), C("#b7e2f2"));
rrect(IX, 104, IW, 824, 26, C("#000000", 0));
// inner side shading + frosty corners
rect(IX, 104, 26, 824, C("#8fc6dd", 110));
rect(IX + IW - 26, 104, 26, 824, C("#8fc6dd", 110));
for (const [fx, fy] of [[IX + 8, 112], [IX + IW - 8, 112], [IX + 8, 920], [IX + IW - 8, 920]] as const) {
  for (let i = 0; i < 16; i++) {
    circle(fx + (rnd() - 0.5) * 90, fy + (rnd() - 0.5) * 60, 4 + rnd() * 12, C("#ffffff", 70));
  }
}
// ceiling light + glow
for (let r = 300; r > 40; r -= 26) ellipse(512, 128, r * 1.25, r * 0.62, C("#fff6c9", 13));
orect(452, 108, 120, 26, 12, C("#fff3b0"), 5);
rect(470, 114, 84, 7, WHITE);

// condensation droplets on the back wall
for (let i = 0; i < 90; i++) {
  const x = IX + 30 + rnd() * (IW - 60);
  const y = 130 + rnd() * 770;
  circle(x, y, 2 + rnd() * 3.4, C("#ffffff", 80));
  circle(x - 1, y - 1, 1.2, C("#ffffff", 170));
}

// shelves (glass, with a bright front edge)
const SHELF = [356, 592, 820];
for (const y of SHELF) {
  rect(IX + 6, y, IW - 12, 13, C("#dff4fc", 190));
  rect(IX + 6, y + 10, IW - 12, 5, C("#7fb8d4"));
  line(IX + 6, y, IX + IW - 6, y, 4, C("#ffffff", 200));
}

// background jars silhouettes for density (behind the cast)
function bgJar(x: number, base: number, w: number, h: number, col: Col): void {
  orect(x, base - h, w, h, 12, col, 5);
  rect(x + 6, base - h - 14, w - 12, 16, C("#8aa7bd"));
  rect(x + 9, base - h + 26, w - 18, h * 0.34, C("#ffffff", 120));
}
bgJar(196, 356, 62, 118, C("#f2b8c6", 200));
bgJar(760, 356, 58, 96, C("#b8e0c8", 200));
bgJar(196, 592, 56, 104, C("#f7d9a0", 190));
bgJar(776, 592, 54, 120, C("#c3d4f2", 190));
bgJar(700, 820, 60, 108, C("#e5c8f2", 190));

// ================= ROW 1: guard, audience, lookout =================
// --- Milk carton standing guard (left), fork-spear in hand ---
shadow(318, 354, 74);
arm(352, 268, 392, 226); // spear arm raised
line(392, 132, 392, 344, 9, C("#9aa7b5")); // spear shaft
line(392, 132, 392, 344, 4, C("#d7e1ea"));
for (const dx of [-13, 0, 13]) line(392 + dx, 86, 392 + dx, 140, 7, C("#c3cfdb")); // fork prongs
line(379, 138, 405, 138, 8, C("#c3cfdb"));
shoe(288, 344, C("#e63950"));
shoe(348, 344, C("#e63950"));
opoly([[258, 196], [318, 140], [378, 196]], C("#3a7bd5")); // gable top
orect(258, 192, 120, 150, 10, C("#fdfdff"), 7);
rect(258, 192, 120, 34, C("#3a7bd5"));
text("MILK", 318, 200, 3.4, WHITE);
ellipse(318, 292, 34, 26, C("#bfe0f7")); // cow spot
ellipse(282, 322, 20, 14, C("#bfe0f7"));
eyes(318, 252, 26, 15, 5, -2); // watching the door
line(292, 228, 310, 236, 7, INK); // stern brows
line(344, 228, 326, 236, 7, INK);
line(304, 286, 332, 286, 7, INK); // flat serious mouth
arm(262, 286, 228, 322); // other arm on hip
// guard's little helmet (a bottle cap)
arc(318, 150, 34, Math.PI * 1.08, Math.PI * 1.92, 16, C("#e63950"));
circle(318, 112, 10, C("#ffd166"));

// --- Eggs in their carton: the audience (centre) ---
shadow(545, 354, 118);
orect(438, 292, 214, 62, 14, C("#d9b98a"), 7); // carton front
rect(438, 292, 214, 16, C("#c4a271"));
text("EGGS", 545, 320, 3.2, C("#7a5a33"));
for (let i = 0; i < 5; i++) {
  const ex = 472 + i * 37;
  const bob = i % 2 === 0 ? 0 : -8;
  oellipse(ex, 256 + bob, 23, 34, C("#fff8ec"), 5);
  eyes(ex, 250 + bob, 9, 7.5, -2, 3); // all eyes on the meeting below
  if (i === 2) grin(ex, 276 + bob, 8, 6);
  else smile(ex, 278 + bob, 7);
  if (i === 0 || i === 4) blush(ex, 270 + bob, 14);
}
// one egg escaped the carton, standing on tiptoe for a better view
shoe(676, 346, C("#3a7bd5"));
oellipse(676, 300, 24, 31, C("#fff8ec"), 5);
eyes(676, 294, 9, 7.5, -3, 3);
grin(676, 314, 9, 7);
arm(656, 308, 630, 282);
arm(696, 308, 720, 280);

// --- Pickle jar lookout (right), binoculars up ---
shadow(768, 354, 66);
orect(708, 176, 120, 178, 20, C("#cdeed8", 165), 7); // glass
rect(714, 156, 108, 26, C("#e63950")); // lid
for (let i = 0; i < 7; i++) rect(722 + i * 15, 158, 6, 22, C("#b81f38"));
// pickles inside
for (const [px, py, tilt] of [[740, 292, -8], [796, 296, 8]] as const) {
  oellipse(px, py, 20, 46, C("#4c9a4c"), 5);
  for (let i = 0; i < 6; i++) circle(px + (rnd() - 0.5) * 22, py - 32 + i * 13, 3.4, C("#79c46a"));
  void tilt;
}
// the lookout pickle, popped out of the brine, scanning with binoculars
oellipse(768, 238, 27, 52, C("#57ab57"), 6);
for (let i = 0; i < 7; i++) circle(768 + (rnd() - 0.5) * 34, 200 + i * 13, 3.6, C("#8fd47e"));
orect(724, 196, 38, 30, 9, INK, 4); // binocular barrels
orect(774, 196, 38, 30, 9, INK, 4);
circle(743, 211, 11, C("#7df0ff"));
circle(793, 211, 11, C("#7df0ff"));
circle(739, 207, 4, WHITE);
circle(789, 207, 4, WHITE);
arm(744, 262, 730, 226);
arm(792, 262, 806, 226);
grin(768, 262, 11, 8);
rect(722, 306, 92, 34, C("#fdf6d8")); // label
text("PICKLE", 768, 314, 2.5, C("#3d7a3d"));

// ================= ROW 2: the secret meeting =================
// --- Cheese wedge, whispering (left) ---
shadow(292, 590, 92);
shoe(252, 580, C("#7c4dff"));
shoe(330, 580, C("#7c4dff"));
opoly([[196, 574], [196, 452], [392, 574]], C("#ffc93c"));
opoly([[196, 452], [392, 574], [392, 540], [228, 440]], C("#f5a623"), 5);
for (const [hx, hy, hr] of [[252, 512, 21], [318, 548, 16], [238, 556, 13], [300, 500, 11]] as const) {
  ocircle(hx, hy, hr, C("#e8930c"), 4);
}
eyes(272, 478, 22, 14, 6, 2); // glancing at the chairman
ellipse(300, 512, 12, 15, C("#7c2d3e")); // whispering "o" mouth
arm(330, 540, 384, 506); // gesturing mid-argument
arm(214, 536, 184, 574);

// --- Leftover container: the chairman (centre, biggest) ---
shadow(520, 590, 112);
shoe(468, 582, C("#16233f"));
shoe(572, 582, C("#16233f"));
orect(414, 428, 212, 148, 22, C("#e8f4fb"), 8); // tub
orect(402, 402, 236, 40, 16, C("#e63950"), 7); // lid worn like a hat brim
rect(402, 428, 236, 9, C("#b81f38"));
// leftover pasta visible through the tub
for (let i = 0; i < 9; i++) {
  arc(452 + (i % 3) * 58, 540 + Math.floor(i / 3) * 16, 20, Math.PI * 0.1, Math.PI * 0.9, 8, C("#f2c14e"));
}
circle(486, 528, 13, C("#c0392b")); // meatballs
circle(556, 544, 13, C("#c0392b"));
eyes(520, 478, 34, 19, 0, 2);
line(472, 446, 500, 440, 8, INK); // important brows
line(568, 446, 540, 440, 8, INK);
grin(520, 512, 26, 17); // mid-speech
blush(520, 506, 62);
// tie
poly([[520, 534], [506, 548], [514, 592], [520, 600], [526, 592], [534, 548]], C("#3a7bd5"));
ocircle(520, 540, 10, C("#2b5ea8"), 4);
// one arm banging a spoon-gavel, the other holding the agenda
arm(622, 486, 662, 424);
line(662, 424, 692, 384, 10, C("#9aa7b5")); // spoon handle
oellipse(702, 368, 16, 22, C("#c3cfdb"), 5); // spoon bowl
arm(418, 492, 368, 528);
opoly([[306, 500], [368, 486], [376, 556], [314, 570]], WHITE, 5); // agenda paper
for (let i = 0; i < 4; i++) line(322, 512 + i * 13, 356, 505 + i * 13, 5, C("#8aa7bd"));
circle(330, 498, 5, C("#e63950"));

// --- Cake with a missing slice, sunglasses, total innocence (right) ---
shadow(762, 590, 96);
shoe(714, 582, C("#ff7bac"));
shoe(810, 582, C("#ff7bac"));
// plate
oellipse(762, 568, 108, 20, C("#dfe9f2"), 6);
// cake body with a wedge cut out on its left
shape(662, 420, 862, 568, (px, py) => {
  const inBody = px >= 672 && px <= 852 && py >= 448 && py <= 560;
  const inCut = px < 762 && py > 448 + (762 - px) * 0.85 && px > 660;
  return inBody && !inCut;
}, C("#f7c8d8"));
line(672, 448, 672, 560, 10, INK);
line(852, 448, 852, 560, 10, INK);
line(672, 560, 852, 560, 10, INK);
line(672, 448, 762, 448, 10, INK);
// exposed sponge inside the cut
poly([[672, 560], [762, 448], [762, 560]], C("#ffe3ae"));
line(762, 448, 672, 560, 9, C("#e8a13c"));
for (let i = 0; i < 7; i++) circle(716 + rnd() * 36, 486 + rnd() * 60, 4, C("#f2c14e"));
// frosting top + drips + cherries
orect(664, 424, 196, 40, 18, C("#fff5f8"), 7);
for (const dx of [692, 736, 788, 830]) {
  ellipse(dx, 468, 13, 20 + (dx % 3) * 5, C("#fff5f8"));
  arc(dx, 468, 13, 0, Math.PI, 5, INK);
}
for (const dx of [700, 762, 824]) {
  ocircle(dx, 416, 15, C("#e63950"), 5);
  line(dx, 404, dx + 10, 388, 5, C("#3d7a3d"));
  circle(dx - 5, 410, 4, WHITE);
}
// layers
line(762, 500, 852, 500, 8, C("#e88bb0"));
line(716, 532, 852, 532, 8, C("#e88bb0"));
// sunglasses + smug mouth: never touched, obviously
orect(726, 476, 46, 34, 12, INK, 4);
orect(782, 476, 46, 34, 12, INK, 4);
line(772, 486, 782, 486, 8, INK);
line(726, 484, 700, 474, 8, INK);
line(828, 484, 850, 474, 8, INK);
line(736, 484, 754, 502, 7, C("#7df0ff"));
line(792, 484, 810, 502, 7, C("#7df0ff"));
arc(790, 528, 20, Math.PI * 0.15, Math.PI * 0.75, 7, INK); // smirk
blush(790, 522, 52);
// arms crossed, crumbs on the plate (evidence!)
arm(684, 552, 744, 532);
arm(848, 552, 790, 532);
for (let i = 0; i < 10; i++) circle(676 + rnd() * 70, 556 + rnd() * 14, 3.4, C("#e8a13c"));

// small jam jar taking minutes, front-centre of the meeting
shadow(660, 590, 40);
orect(628, 514, 64, 74, 14, C("#f2b8c6"), 6);
rect(634, 500, 52, 18, C("#e63950"));
eyes(660, 546, 14, 10, 0, -3);
smile(660, 564, 10);
text("JAM", 660, 572, 2.2, C("#b81f38"));

// ================= ROW 3: party downstairs, ketchup asleep =================
// --- Pizza slice DJ (left) with headphones ---
shadow(300, 818, 92);
shoe(258, 810, C("#e63950"));
shoe(342, 810, C("#e63950"));
opoly([[212, 664], [388, 664], [300, 806]], C("#ffd166"));
opoly([[212, 664], [388, 664], [376, 700], [224, 700]], C("#e8a13c"), 5); // crust
for (const [px, py] of [[252, 736], [348, 736], [300, 782]] as const) {
  ocircle(px, py, 17, C("#c0392b"), 5);
  circle(px - 5, py - 5, 4, C("#e88b7d"));
}
arc(300, 690, 62, Math.PI * 1.05, Math.PI * 1.95, 12, INK); // headphone band
orect(228, 676, 30, 44, 12, C("#7c4dff"), 5);
orect(342, 676, 30, 44, 12, C("#7c4dff"), 5);
closedEyes(300, 720, 24, 13); // lost in the music
grin(300, 752, 20, 14);
arm(238, 740, 196, 700);
arm(362, 740, 404, 700);
// music notes
for (const [nx, ny, s] of [[196, 648, 1], [412, 640, -1], [352, 612, 1]] as const) {
  ellipse(nx, ny, 13, 10, C("#7c4dff"));
  line(nx + 12 * s, ny - 2, nx + 12 * s, ny - 44, 7, C("#7c4dff"));
  poly([[nx + 12 * s, ny - 44], [nx + 34 * s, ny - 34], [nx + 12 * s, ny - 24]], C("#7c4dff"));
}

// --- Soda cans dancing (centre) ---
function sodaCan(cx: number, base: number, col: Col, label: string, tilt: number): void {
  shadow(cx, base + 2, 52);
  shoe(cx - 26, base - 6, INK);
  shoe(cx + 28, base - 6, INK);
  const top = base - 168 + tilt;
  orect(cx - 44, top, 88, 158, 16, col, 7);
  ellipse(cx, top + 4, 40, 12, C("#d7e1ea"));
  ellipse(cx, top + 4, 22, 7, C("#9aa7b5"));
  rect(cx - 44, top + 58, 88, 44, C("#ffffff", 200));
  text(label, cx, top + 68, 3.4, col);
  eyes(cx, top + 34, 18, 11, 0, -2);
  grin(cx, top + 52, 13, 9);
  blush(cx, top + 48, 32);
}
sodaCan(492, 818, C("#e63950"), "COLA", 0);
arm(450, 700, 414, 656);
arm(534, 700, 540, 640);
// party hat on the cola
opoly([[492, 578], [464, 646], [520, 646]], C("#ffd166"), 5);
circle(492, 574, 12, C("#ff7bac"));
line(476, 622, 508, 622, 7, C("#3a7bd5"));
sodaCan(598, 818, C("#2ec4b6"), "FIZZ", -14);
arm(576, 686, 540, 730);
arm(660, 686, 696, 642);

// --- Broccoli tree + carrot audience (right-centre) ---
shadow(716, 818, 48);
opoly([[716, 818], [700, 742], [732, 742]], C("#a8d08d"), 5); // stalk
for (const [bx, by, br] of [[714, 692, 40], [682, 718, 28], [746, 718, 28], [714, 652, 32]] as const) {
  ocircle(bx, by, br, C("#3d9142"), 6);
}
for (let i = 0; i < 26; i++) {
  circle(716 + (rnd() - 0.5) * 110, 682 + (rnd() - 0.5) * 92, 4.5, C("#57ab57"));
}
eyes(706, 700, 17, 11, -4, 0);
smile(706, 722, 13);
blush(706, 716, 30);

// --- Ketchup bottle, fast asleep (far right) ---
shadow(806, 818, 56);
shoe(772, 810, C("#16233f"));
shoe(838, 810, C("#16233f"));
orect(762, 668, 88, 140, 26, C("#d62828"), 7);
opoly([[778, 668], [834, 668], [820, 624], [792, 624]], C("#d62828"), 5); // neck
orect(788, 596, 36, 34, 8, C("#f4f7ff"), 5); // cap
rect(762, 724, 88, 52, C("#fdf6d8"));
text("KETCHUP", 806, 740, 1.8, C("#b81f38"));
closedEyes(806, 696, 20, 12);
ellipse(806, 716, 9, 11, C("#7c2d3e")); // snoring mouth
arm(766, 752, 736, 786);
arm(846, 752, 872, 722);
// Zzz drifting up
text("Z", 846, 632, 3.4, C("#3a5a8c"));
text("Z", 866, 594, 4.6, C("#3a5a8c"));
text("Z", 888, 546, 6, C("#3a5a8c"));

// ================= crisper drawer =================
orect(IX + 18, 836, IW - 36, 86, 18, C("#cfeef8", 150), 6);
rect(IX + 18, 836, IW - 36, 20, C("#ffffff", 120));
orect(452, 862, 120, 20, 10, C("#7fb8d4"), 5); // handle
// lettuce + tomatoes peeking over the drawer front
for (const [lx, lr] of [[300, 34], [378, 40], [640, 38], [722, 34]] as const) {
  ocircle(lx, 848, lr, C("#8fd47e"), 6);
  arc(lx, 848, lr * 0.62, Math.PI * 0.1, Math.PI * 0.9, 6, C("#57ab57"));
}
for (const tx of [478, 548]) {
  ocircle(tx, 852, 28, C("#e63950"), 6);
  poly([[tx - 16, 816], [tx, 800], [tx + 16, 816], [tx, 826]], C("#3d7a3d"));
  circle(tx - 11, 832, 6, C("#ffb3c1"));
}
eyes(378, 844, 16, 10, 0, -4); // lettuce is awake too
smile(378, 860, 11);
closedEyes(640, 846, 15, 10);

// fridge door edge + handle on the right, light spilling out
poly([[906, 60], [972, 110], [972, 900], [906, 952]], C("#4a6a8f"));
poly([[906, 60], [972, 110], [972, 900], [906, 952]], C("#9fd8f2", 26));
line(928, 300, 928, 560, 16, C("#d7e1ea"));
line(928, 300, 928, 560, 7, C("#ffffff"));
// door bins with bottles
for (const by of [240, 470, 700]) {
  orect(916, by, 46, 74, 10, C("#7fa3c8"), 5);
  orect(926, by - 44, 26, 52, 8, C("#ffd166"), 4);
  rect(934, by - 58, 10, 16, C("#e63950"));
}

// vignette: night pressing in at the corners
for (let r = 760; r > 560; r -= 24) {
  shape(0, 0, W, H, (px, py) => Math.hypot(px - 512, py - 500) > r, C("#05081c", 16));
}

// ================= PNG encode (downscale + zlib) =================
const raw = Buffer.alloc(H * (1 + W * 4));
for (let y = 0; y < H; y++) {
  const rowOff = y * (1 + W * 4);
  raw[rowOff] = 0; // filter: none
  for (let x = 0; x < W; x++) {
    let r = 0, g = 0, b = 0;
    for (let dy = 0; dy < S; dy++) {
      for (let dx = 0; dx < S; dx++) {
        const i = ((y * S + dy) * BW + x * S + dx) * 4;
        r += buf[i];
        g += buf[i + 1];
        b += buf[i + 2];
      }
    }
    const o = rowOff + 1 + x * 4;
    raw[o] = r / (S * S);
    raw[o + 1] = g / (S * S);
    raw[o + 2] = b / (S * S);
    raw[o + 3] = 255;
  }
}

const CRC_TABLE = new Int32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[n] = c;
}
function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0);
ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // colour type RGBA
const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk("IHDR", ihdr),
  chunk("IDAT", deflateSync(raw, { level: 9 })),
  chunk("IEND", Buffer.alloc(0)),
]);

let outPath = "/output/entry.png";
try {
  mkdirSync("/output", { recursive: true });
  writeFileSync(outPath, png);
} catch {
  outPath = "entry.png";
  writeFileSync(outPath, png);
}
console.log(`wrote ${outPath} (${W}x${H}, ${png.length} bytes)`);
