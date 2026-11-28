#!/usr/bin/env node
'use strict';
/**
 * make-icon.cjs —— 纯 Node（零第三方依赖）生成墨引 NovelStudio 的 512×512 应用图标
 *
 * 图形构成：
 *   · 深色圆角方块底（SDF 抗锯齿）
 *   · 紫 → 青 斜向渐变 + 中心高光 + 四角压暗
 *   · 白色羽毛（叶形羽片 + 羽轴细缝 + 露出的羽根），带紫青辉光
 *   · 三两点墨迹散落在羽根下方
 *
 * PNG 编码完全手写：IHDR / IDAT(zlib.deflateSync) / IEND + CRC32。
 *
 * 用法：
 *   node tools/make-icon.cjs              # 写入 app/renderer/icon.png
 *   node tools/make-icon.cjs out.png      # 写到指定路径
 * 可重复执行，结果确定（无随机数）。
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SIZE = 512;
const SS = 3; // 每个像素 3×3 超采样，用于羽毛边缘抗锯齿
const DEFAULT_OUT = path.join(__dirname, '..', 'app', 'renderer', 'icon.png');

/* ------------------------------------------------------------------ *
 * 0. 小工具
 * ------------------------------------------------------------------ */
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => a + (b - a) * t;
const mixRGB = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

/* ------------------------------------------------------------------ *
 * 1. 配色
 * ------------------------------------------------------------------ */
const C = {
  dark: [9, 11, 18],       // 底色（近黑）
  violet: [124, 92, 255],  // 主紫
  cyan: [30, 226, 214],    // 辅青
  white: [255, 255, 255],
  ink: [226, 234, 255],    // 羽毛暗部（偏冷的白）
};

/* ------------------------------------------------------------------ *
 * 2. 底板：圆角矩形 SDF
 * ------------------------------------------------------------------ */
const INSET = 8;      // 四周留白
const RADIUS = 110;   // 圆角半径

function roundRectSDF(x, y) {
  const cx = SIZE / 2;
  const cy = SIZE / 2;
  const hw = SIZE / 2 - INSET;
  const hh = SIZE / 2 - INSET;
  const qx = Math.abs(x - cx) - (hw - RADIUS);
  const qy = Math.abs(y - cy) - (hh - RADIUS);
  const d = Math.min(Math.max(qx, qy), 0) + Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) - RADIUS;
  return d;
}
function roundRectCoverage(x, y) {
  return clamp(0.5 - roundRectSDF(x, y), 0, 1);
}

/* ------------------------------------------------------------------ *
 * 3. 底色：紫青斜向渐变
 * ------------------------------------------------------------------ */
function gradT(x, y) {
  // 左上偏紫、右下偏青
  return clamp((x * 0.56 + y * 0.44) / (SIZE - 1), 0, 1);
}

function backgroundColor(x, y) {
  const t = gradT(x, y);
  // 先把渐变压在深色底上，保证整体是「深色图标」
  let c = mixRGB(C.violet, C.cyan, t);
  c = mixRGB(C.dark, c, 0.5);

  // 左上柔光，让紫色一侧更通透
  const gx = (x - SIZE * 0.26) / SIZE;
  const gy = (y - SIZE * 0.20) / SIZE;
  const gl = Math.exp(-(gx * gx + gy * gy) / 0.085);
  c = mixRGB(c, mixRGB(C.violet, C.white, 0.3), gl * 0.26);

  // 右下青色反光
  const cxt = (x - SIZE * 0.86) / SIZE;
  const cyt = (y - SIZE * 0.90) / SIZE;
  const cr = Math.exp(-(cxt * cxt + cyt * cyt) / 0.075);
  c = mixRGB(c, mixRGB(C.cyan, C.white, 0.12), cr * 0.24);

  // 倾斜亮带（很轻的一道光）
  const band = Math.exp(-Math.pow((x + y - SIZE * 1.12) / (SIZE * 0.16), 2));
  c = mixRGB(c, C.white, band * 0.045);

  // 暗角
  const dx = (x - SIZE / 2) / (SIZE / 2);
  const dy = (y - SIZE / 2) / (SIZE / 2);
  const r = Math.hypot(dx, dy) / 1.414;
  c = mixRGB(c, C.dark, smoothstep(0.5, 1.0, r) * 0.56);

  return c;
}

/* ------------------------------------------------------------------ *
 * 4. 羽毛几何：叶形羽片 + 羽轴 + 墨点
 * ------------------------------------------------------------------ */
const BASE = { x: 178, y: 378 };  // 羽根（左下）
const TIP = { x: 354, y: 132 };   // 羽尖（右上）
const LEN = Math.hypot(TIP.x - BASE.x, TIP.y - BASE.y);
const UX = (TIP.x - BASE.x) / LEN;
const UY = (TIP.y - BASE.y) / LEN;
const NX = -UY;
const NY = UX;
const VANE_W = 76;

/** 沿羽轴的半宽（越靠羽尖越尖） */
function vaneHalf(u) {
  if (u <= 0.012 || u >= 0.996) return 0;
  const s = Math.sin(Math.PI * Math.pow(u, 0.86));
  return VANE_W * Math.pow(Math.max(0, s), 0.66);
}

/** 羽毛边缘的锯齿（模拟羽枝） */
function edgeNotch(u, side) {
  const period = 14;
  const ph = (u * period + (side > 0 ? 0 : 0.5)) % 1;
  const tri = 1 - Math.abs(ph * 2 - 1);
  return 1 - 0.085 * tri;
}

function insideVane(u, v) {
  const hw = vaneHalf(u);
  if (hw < 1) return false;
  const top = hw * edgeNotch(u, 1);
  const bot = hw * 0.86 * edgeNotch(u, -1) * (u < 0.26 ? 0.62 : 1);
  if (v > top || v < -bot) return false;
  if (Math.abs(v) < 2.6) return false; // 羽轴细缝（背景透出）
  return true;
}

/** 露在羽片外的那段羽根 */
function insideQuill(u, v) {
  if (u < -0.115 || u > 0.16) return false;
  const t = clamp((u + 0.115) / 0.275, 0, 1);
  const w = mix(4.0, 2.2, t);
  return Math.abs(v) <= w;
}

/** 墨点：散在羽根下方的三点墨迹 */
const DOTS = [
  { x: 151, y: 424, r: 9 },
  { x: 177, y: 450, r: 5.5 },
  { x: 134, y: 449, r: 4 },
  { x: 199, y: 410, r: 3.2 },
];

function insideFeather(x, y) {
  const dx = x - BASE.x;
  const dy = y - BASE.y;
  const u = (dx * UX + dy * UY) / LEN;
  const v = dx * NX + dy * NY;
  if (insideVane(u, v) || insideQuill(u, v)) return true;
  for (let i = 0; i < DOTS.length; i++) {
    const d = DOTS[i];
    if ((x - d.x) * (x - d.x) + (y - d.y) * (y - d.y) <= d.r * d.r) return true;
  }
  return false;
}

/* ------------------------------------------------------------------ *
 * 5. 羽化掩膜 + 辉光（盒式模糊近似高斯）
 * ------------------------------------------------------------------ */
function buildFeatherMask() {
  const m = new Float32Array(SIZE * SIZE);
  const inv = 1 / (SS * SS);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      let hit = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          if (insideFeather(px, py)) hit++;
        }
      }
      if (hit) m[y * SIZE + x] = hit * inv;
    }
  }
  return m;
}

function boxBlur(src, radius, passes) {
  const w = SIZE;
  const h = SIZE;
  let a = src;
  let b = new Float32Array(w * h);
  const norm = 1 / (radius * 2 + 1);
  for (let p = 0; p < passes; p++) {
    // 横向
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += a[row + clamp(i, 0, w - 1)];
      for (let x = 0; x < w; x++) {
        b[row + x] = sum * norm;
        sum += a[row + clamp(x + radius + 1, 0, w - 1)] - a[row + clamp(x - radius, 0, w - 1)];
      }
    }
    // 纵向
    for (let x = 0; x < w; x++) {
      let sum = 0;
      for (let i = -radius; i <= radius; i++) sum += b[clamp(i, 0, h - 1) * w + x];
      for (let y = 0; y < h; y++) {
        a[y * w + x] = sum * norm;
        sum += b[clamp(y + radius + 1, 0, h - 1) * w + x] - b[clamp(y - radius, 0, h - 1) * w + x];
      }
    }
  }
  return a;
}

/* ------------------------------------------------------------------ *
 * 6. 合成
 * ------------------------------------------------------------------ */
function render() {
  const feather = buildFeatherMask();
  const glow = boxBlur(Float32Array.from(feather), 13, 3);
  const pixels = Buffer.alloc(SIZE * SIZE * 4);

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;

      // 底板 alpha（圆角 SDF 自带 1px 抗锯齿）
      const a = roundRectCoverage(x + 0.5, y + 0.5);
      if (a <= 0) continue;

      let c = backgroundColor(x, y);

      // 内侧细边：靠近边缘处压一点亮度，再描一道很淡的白边
      const sd = roundRectSDF(x + 0.5, y + 0.5); // <0 在内部
      const edge = -sd;
      if (edge < 3.2) {
        const k = 1 - edge / 3.2;
        c = mixRGB(c, C.white, 0.10 * k * k);
      }

      // 羽毛辉光（紫青）
      const g = glow[i];
      if (g > 0.003) {
        const gc = mixRGB(C.violet, C.cyan, gradT(x, y));
        const ga = clamp(g * 0.95, 0, 0.82);
        c = mixRGB(c, gc, ga);
      }

      // 羽毛本体：从羽尖的纯白到羽根的冷白
      const f = feather[i];
      if (f > 0) {
        const dx = (x - BASE.x) * UX + (y - BASE.y) * UY;
        const u = clamp(dx / LEN, 0, 1);
        const fc = mixRGB(C.ink, C.white, 0.35 + 0.65 * smoothstep(0.05, 0.95, u));
        c = mixRGB(c, fc, f);
      }

      const o = i * 4;
      pixels[o] = Math.round(clamp(c[0], 0, 255));
      pixels[o + 1] = Math.round(clamp(c[1], 0, 255));
      pixels[o + 2] = Math.round(clamp(c[2], 0, 255));
      pixels[o + 3] = Math.round(clamp(a, 0, 1) * 255);
    }
  }
  return pixels;
}

/* ------------------------------------------------------------------ *
 * 7. 最小 PNG 编码器（RGBA8，filter 0）
 * ------------------------------------------------------------------ */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const t = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
  return Buffer.concat([len, t, data, crc]);
}

function encodePNG(pixels, width, height) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type: RGBA
  ihdr[10] = 0; // deflate
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // no interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: None
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ------------------------------------------------------------------ *
 * 8. 入口
 * ------------------------------------------------------------------ */
function main() {
  const out = process.argv[2] ? path.resolve(process.argv[2]) : DEFAULT_OUT;
  const started = Date.now();
  const pixels = render();
  const png = encodePNG(pixels, SIZE, SIZE);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, png);

  const head = Array.from(png.slice(0, 8)).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' ');
  console.log('图标已生成：' + out);
  console.log('尺寸：' + SIZE + '×' + SIZE + '（RGBA8）');
  console.log('字节数：' + png.length + ' 字节');
  console.log('前 8 字节：' + head);
  console.log('耗时：' + (Date.now() - started) + ' ms');
}

main();
