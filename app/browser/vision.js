'use strict';
// 视觉兜底：截图 → Windows 自带 OCR（Windows.Media.Ocr，离线、免安装）→ 按文案定位并点击/输入。
// 用于 DOM 选择器完全失效的页面（canvas 渲染、深层 iframe、加密类名）。
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { sleep } = require('../util/core.js');
const { humanClick } = require('./human.js');

// 打包后 app.asar 里的文件 PowerShell 读不到，必须先把脚本释放到临时目录
function ocrScript() {
  try { return require('../debug/ocrscript.js').scriptPath(); }
  catch (e) { return path.join(__dirname, '..', 'debug', 'ocr.ps1'); }
}

const OCR_SUPPORTED = process.platform === 'win32';

function runOcr(pngFile) {
  return new Promise(function (resolve, reject) {
    if (!OCR_SUPPORTED) {
      reject(new Error('当前系统（' + process.platform + '）不支持系统 OCR，视觉兜底已跳过'));
      return;
    }
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ocrScript(), '-Path', pngFile];
    const ps = spawn('powershell.exe', args, { windowsHide: true });
    let out = '';
    let err = '';
    let settled = false;
    // 硬超时：OCR 进程偶尔会因为 WinRT 初始化卡住不退出，必须自己兜底杀掉，
    // 否则上层（点击 / 输入）会一直 await 下去，整个任务像卡死一样。
    const timer = setTimeout(function () {
      if (settled) return;
      settled = true;
      try { ps.kill(); } catch (e) {}
      reject(new Error('OCR 超时（25 秒未返回）'));
    }, 25000);
    const done = function (fn, arg) { if (settled) return; settled = true; clearTimeout(timer); fn(arg); };
    ps.stdout.on('data', function (d) { out += d.toString('utf8'); });
    ps.stderr.on('data', function (d) { err += d.toString('utf8'); });
    ps.on('error', function (e) { done(reject, e); });
    ps.on('close', function () {
      const s = out.trim();
      const i = s.indexOf('{');
      if (i < 0) { done(reject, new Error('OCR 无输出：' + (err || s).slice(0, 120))); return; }
      try { done(resolve, JSON.parse(s.slice(i))); } catch (e) { done(reject, new Error('OCR 输出无法解析：' + s.slice(0, 120))); }
    });
  });
}

/** 把像素坐标换算成 CSS 坐标（截图是设备像素，点击要用 DIP） */
function normalizeLines(lines, scale) {
  const k = scale && scale > 0 ? scale : 1;
  return (lines || []).map(function (l) {
    return { text: l.text, x: l.x / k, y: l.y / k, w: l.w / k, h: l.h / k };
  });
}

/** 在一堆识别行里找匹配文案，返回命中的行（含中心点） */
function findLine(lines, patterns) {
  const list = Array.isArray(patterns) ? patterns : [patterns];
  const res = list.map(function (p) { return p instanceof RegExp ? p : new RegExp(p); });
  for (let i = 0; i < (lines || []).length; i++) {
    const line = lines[i];
    const compact = String(line.text || '').replace(/\s+/g, '');
    for (let j = 0; j < res.length; j++) {
      if (res[j].test(compact) || res[j].test(String(line.text || ''))) {
        return { text: line.text, x: line.x, y: line.y, w: line.w, h: line.h, cx: line.x + line.w / 2, cy: line.y + line.h / 2 };
      }
    }
  }
  return null;
}

/** 截屏并 OCR 当前页，返回 { lines, scale, file } */
async function ocrPage(wc, opts) {
  opts = opts || {};
  const img = await wc.capturePage();
  const png = path.join(os.tmpdir(), 'ns-ocr-' + Date.now() + '.png');
  fs.writeFileSync(png, img.toPNG());
  const shot = img.getSize();
  let dipW = shot.width;
  try { const b = wc.getContentBounds ? wc.getContentBounds() : null; if (b && b.width) dipW = b.width; } catch (e) {}
  const scale = dipW ? shot.width / dipW : 1;
  const res = await runOcr(png);
  if (!res || res.ok !== true) throw new Error((res && res.err) || 'OCR 失败');
  return { lines: normalizeLines(res.lines, scale), scale: scale, file: png, lang: res.lang };
}

async function clickPoint(wc, x, y) {
  // 拟人化：分步移动 + 抖动，降低被风控判定为脚本的概率
  await humanClick(wc, x, y);
}

/** 按文案在页面上视觉查找并点击；返回命中行或 null */
async function visionClick(wc, patterns, opts) {
  opts = opts || {};
  const page = await ocrPage(wc);
  const hit = findLine(page.lines, patterns);
  if (!hit) return null;
  const dx = opts.dx || 0;
  const dy = opts.dy || 0;
  await clickPoint(wc, hit.cx + dx, hit.cy + dy);
  await sleep(opts.afterMs || 500);
  return hit;
}

/** 视觉定位标签 → 点它右侧的输入框 → 输入文字 */
async function visionFill(wc, patterns, value, opts) {
  opts = opts || {};
  const page = await ocrPage(wc);
  const hit = findLine(page.lines, patterns);
  if (!hit) return false;
  // 标签右侧 40~220px 通常是输入框；纵向取标签中线
  await clickPoint(wc, hit.x + hit.w + (opts.gap || 60), hit.cy);
  await sleep(220);
  if (opts.clear !== false) {
    try { wc.sendInputEvent({ type: 'keyDown', keyCode: 'A', modifiers: ['control'] }); wc.sendInputEvent({ type: 'keyUp', keyCode: 'A', modifiers: ['control'] }); } catch (e) {}
  }
  wc.insertText(String(value == null ? '' : value));
  await sleep(160);
  return true;
}

/** 页面 OCR 全文是否包含某段文字 */
async function visionHas(wc, patterns) {
  const page = await ocrPage(wc);
  return !!findLine(page.lines, patterns);
}

module.exports = { ocrPage: ocrPage, findLine: findLine, normalizeLines: normalizeLines, visionClick: visionClick, visionFill: visionFill, visionHas: visionHas, runOcr: runOcr };
