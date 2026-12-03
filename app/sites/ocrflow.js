'use strict';
// 纯视觉操作：截图 → OCR 找文字坐标 → 真实鼠标点击。不查 DOM、不猜 URL。
const { sleep } = require('../util/core.js');
const vision = require('../browser/vision.js');
const { humanClick } = require('../browser/human.js');

/**
 * 在屏幕上按文字点击，直到命中其一。
 * @param {string[]} texts 候选文案（按优先级）
 * @returns {Promise<string>} 命中的文案
 */
const OCR_OK = process.platform === 'win32';

async function clickText(wc, texts, opts) {
  opts = opts || {};
  if (!OCR_OK) return '';
  const page = await vision.ocrPage(wc);
  const hit = vision.findLine(page.lines, texts);
  if (!hit) return '';
  await humanClick(wc, hit.cx, hit.cy);
  if (opts.afterMs !== 0) await sleep(opts.afterMs || 1500);
  return hit.text;
}

/** 等某段文字出现在屏幕上（最多 timeoutMs） */
async function waitText(wc, texts, timeoutMs) {
  const limit = timeoutMs || 8000;
  const started = Date.now();
  while (Date.now() - started < limit) {
    const page = await vision.ocrPage(wc).catch(() => null);
    if (page) {
      const hit = vision.findLine(page.lines, texts);
      if (hit) return hit;
    }
    await sleep(700);
  }
  return null;
}

/**
 * 按文案点击：先找入口，找不到就悬停「作品相关」后再找子项。
 * 返回 {ok, by} 便于日志排查。
 */
async function enterByVision(wc, opts) {
  opts = opts || {};
  if (!OCR_OK) return { ok: false, by: '', why: '非 Windows 系统，跳过视觉模式' };
  // 1) 直接有「章节管理」
  let by = await clickText(wc, ['章节管理'], { afterMs: 1800 }).catch(() => '');
  if (by) return { ok: true, by: '章节管理' };
  // 2) 悬停「作品相关」再点「去写章节」
  const page = await vision.ocrPage(wc);
  const wr = vision.findLine(page.lines, ['作品相关']);
  if (wr) {
    const { humanHover } = require('../browser/human.js');
    await humanHover(wc, wr.cx, wr.cy);
    await sleep(1200);
    by = await clickText(wc, ['去写章节', '写新章节', '继续创作'], { afterMs: 2000 }).catch(() => '');
    if (by) return { ok: true, by: '作品相关→' + by };
  }
  return { ok: false, by: '' };
}

/** 进入章节编辑页：点「新建章节 / 写新章节 / 开始创作」 */
async function openEditor(wc) {
  if (!OCR_OK) return '';
  const by = await clickText(wc, ['新建章节', '写新章节', '新建章节 ', '开始创作', '继续创作'], { afterMs: 2200 }).catch(() => '');
  return by || '';
}

module.exports = { clickText, waitText, enterByVision, openEditor };
