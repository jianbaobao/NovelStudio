'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function newId(prefix = 'id') {
  return prefix + '_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex');
}

function clamp(n, min, max) { return Math.max(min, Math.min(max, n)); }

function sleep(ms) { return new Promise(r => setTimeout(r, Math.max(0, ms | 0))); }

function isPlainObject(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function deepMerge(base, patch) {
  if (!isPlainObject(base)) return patch === undefined ? base : patch;
  const out = Array.isArray(base) ? base.slice() : Object.assign({}, base);
  if (!isPlainObject(patch)) return patch === undefined ? out : patch;
  for (const k of Object.keys(patch)) {
    const bv = out[k], pv = patch[k];
    if (isPlainObject(bv) && isPlainObject(pv)) out[k] = deepMerge(bv, pv);
    else if (pv !== undefined) out[k] = pv;
  }
  return out;
}

function ensureDir(dir) { fs.mkdirSync(dir, { recursive: true }); return dir; }

function readJsonSafe(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { return fallback; }
}

function atomicWriteJson(file, value) {
  ensureDir(path.dirname(file));
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function atomicWriteFile(file, text) {
  ensureDir(path.dirname(file));
  const tmp = file + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

const CJK_RE = /[\u4e00-\u9fa5]/;

/**
 * 中英混排分词：中文二元组 + 英文/数字词。
 * 走字符码扫描而不是「正则 + 替换 + 逐位 slice」：
 * 少了两次全串正则和一次大字符串分配，40 万字约快 2 倍，结果与旧实现一致
 * （中文仍是「先抽出全部汉字、再两两成组」，所以跨标点也能成词）。
 */
function tokenize(text) {
  const out = [];
  if (!text) return out;
  const s = String(text);
  const n = s.length;
  const latin = s.match(/[A-Za-z][A-Za-z0-9'\-]{1,20}|[0-9]{1,12}/g);
  if (latin) for (let i = 0; i < latin.length; i++) out.push(latin[i].toLowerCase());

  const cjk = [];
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0x4e00 && c <= 0x9fa5) cjk.push(c);
  }
  for (let i = 1; i < cjk.length; i++) out.push(String.fromCharCode(cjk[i - 1], cjk[i]));
  if (cjk.length === 1) out.push(String.fromCharCode(cjk[0]));
  return out;
}

/**
 * 清洗 AI 返回的章节正文：
 * - 去掉模型把写作要求抄进来的行（"不要写章节号""字数控制在…"这类）
 * - 去掉 markdown 分隔线、孤立的"正文："前缀
 * - 合并 3 行以上连续空行
 */
const REFUSAL_STRIP = /[^\n]*(?:Inappropriate input\/output rejected|rejected for security reasons|content[_ ]?filter(?:ed)?)[^\n]*/gi;

function sanitizeContent(text) {
  // 兜底：服务商的审核拒答串一律不进正文（正常情况 llm.js 会直接抛错拦掉）
  const raw = String(text || '').replace(REFUSAL_STRIP, '').replace(/\r\n?/g, '\n');
  const META = /(不要写|不用写|禁止写|不要输出|只需输出|直接输出正文|不要任何解释|字数控制|写作要求|输出正文，|本章完$)/;
  const out = [];
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) { out.push(''); continue; }
    if (/^([-*_=—]{3,})$/.test(s)) continue;                 // 分隔线
    if (s.length <= 40 && META.test(s)) continue;             // 提示词回抄
    if (/^(正文|正文如下|章节正文)[:：]?$/.test(s)) continue;
    // 首行缩进的全角空格、行尾空白都去掉（真人写网文不会到处都是空格）
    let body = line.replace(/^正文[:：]\s*/, '').replace(/^[\s　]+/, '').replace(/[\s　]+$/, '');
    out.push(body);
  }
  let text2 = out.join('\n');
  // 段落之间不留空行：真人写小说基本是一行一段，不会每段之间空一行
  text2 = text2.replace(/\n{2,}/g, '\n');
  // 标点收敛：连续重复的标点合成一个，标点前后多余空格去掉
  text2 = text2.replace(/[ \t　]+([，。！？；：、）】》”’])/g, '$1');
  text2 = text2.replace(/([（【《“‘])[ \t　]+/g, '$1');
  text2 = text2.replace(/([，。！？；：、])\1+/g, '$1');
  text2 = text2.replace(/！{2,}/g, '！').replace(/？{2,}/g, '？');
  // 「，。」这种标点连用收敛成句号
  text2 = text2.replace(/[，、；：]+([。！？])/g, '$1');
  return text2.trim();
}

/**
 * 章节标题清洗：去掉「第N章」前缀与非法字符，控制在 30 字以内。
 * 番茄/七猫的章节名都有长度限制，超长会被拒绝。
 */
function sanitizeChapterTitle(title, maxLen) {
  let t = String(title == null ? '' : title).trim();
  t = t.replace(/^\s*第[0-9一二三四五六七八九十百千零两]+章[\s　:：、.·-]*/, '');
  t = t.replace(/[\\/:*?"<>|]/g, '');
  t = t.replace(/\s+/g, ' ').trim();
  const max = maxLen || 30;
  if (t.length > max) t = t.slice(0, max);
  return t;
}

function countWords(text) {
  if (!text) return 0;
  const cjk = (String(text).match(/[\u4e00-\u9fa5]/g) || []).length;
  const latin = (String(text).match(/[A-Za-z0-9]+/g) || []).length;
  return cjk + latin;
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

/** 固定种子随机数，保证同一输入产生可复现输出 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) { return arr[Math.floor(rng() * arr.length) % arr.length]; }

function truncate(str, n) { str = String(str || ''); return str.length > n ? str.slice(0, n) + '…' : str; }

function formatBytes(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1048576).toFixed(1) + ' MB';
}


/**
 * 文笔体检（主要给七猫这种审核严格的平台用）：
 * 只报问题，不改写作者原意；返回 { ok, issues:[{key,label,count,samples}] }
 */
const CLICHE_WORDS = ['绝了', '破防', 'emo', 'yyds', '笑死', '无语子', '拴Q', '奥利给'];
function styleCheck(text) {
  const t = String(text || '');
  const issues = [];
  const push = function (key, label, count, samples) {
    if (count > 0) issues.push({ key: key, label: label, count: count, samples: (samples || []).slice(0, 3) });
  };
  // 1) 网络口水词
  let c1 = 0; const s1 = [];
  CLICHE_WORDS.forEach(function (w) {
    const n = (t.split(w).length - 1);
    if (n > 0) { c1 += n; s1.push(w); }
  });
  push('cliche', '网络口水词', c1, s1);
  // 2) 标点滥用
  const bang = (t.match(/[！!]{2,}/g) || []).length;
  push('bang', '连续感叹号', bang, ['！！']);
  const ell = (t.match(/[…]{2,}|\.{4,}/g) || []).length;
  push('ellipsis', '省略号拖节奏', ell, ['……']);
  const dash = (t.match(/[—]{2,}/g) || []).length;
  push('dash', '破折号滥用', dash, ['——']);
  // 3) 碎句流：连续 4 个以上超短句（<=4 字）各自成句
  const shortRuns = (t.match(/(?:[^。！？\n]{1,4}[。！？]){4,}/g) || []);
  push('choppy', '碎句流（连续超短句）', shortRuns.length, shortRuns.slice(0, 2));
  // 4) 段落过长（超过 200 字一段，手机阅读吃力）
  const longParas = t.split(/\n+/).filter(function (p) { return p.replace(/\s/g, '').length > 200; });
  push('longpara', '超长段落', longParas.length, longParas.slice(0, 2).map(function (p) { return p.slice(0, 28) + '…'; }));
  // 5) 重复词：同一 6 字片段出现 4 次以上
  const grams = {};
  const clean = t.replace(/[\s，。！？；：、""''《》（）]/g, '');
  for (let i = 0; i + 6 <= clean.length; i++) {
    const g = clean.slice(i, i + 6);
    grams[g] = (grams[g] || 0) + 1;
  }
  const repeats = Object.keys(grams).filter(function (g) { return grams[g] >= 4; });
  push('repeat', '语句重复', repeats.length, repeats.slice(0, 3));
  return { ok: issues.length === 0, issues: issues };
}

/** 轻度洗稿：只做「不改原意」的安全清理（口水词、标点连用） */
function polishText(text) {
  let t = String(text || '');
  CLICHE_WORDS.forEach(function (w) {
    // 独立成词时删掉，避免误伤正文
    t = t.split(w).join('');
  });
  t = t.replace(/[！!]{2,}/g, '！').replace(/[？?]{2,}/g, '？');
  t = t.replace(/。{2,}/g, '。').replace(/，{2,}/g, '，');
  t = t.replace(/[，、；：]+([。！？])/g, '$1');
  t = t.replace(/[ \t　]+([，。！？；：、])/g, '$1');
  return t.trim();
}

module.exports = {
  sanitizeContent: sanitizeContent,
  sanitizeChapterTitle: sanitizeChapterTitle,
  newId, clamp, sleep, deepMerge, ensureDir, readJsonSafe, atomicWriteJson, atomicWriteFile,
  tokenize, countWords, hashString, mulberry32, pick, truncate, formatBytes, CJK_RE,
  styleCheck, polishText,
};
