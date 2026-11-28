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

/** 中英混排分词：中文二元组 + 英文/数字词 */
function tokenize(text) {
  const out = [];
  if (!text) return out;
  const latin = String(text).match(/[A-Za-z][A-Za-z0-9'\-]{1,20}|[0-9]{1,12}/g);
  if (latin) for (const w of latin) out.push(w.toLowerCase());
  const cjk = String(text).replace(/[^\u4e00-\u9fa5]+/g, '');
  for (let i = 0; i < cjk.length - 1; i++) out.push(cjk.slice(i, i + 2));
  if (cjk.length === 1) out.push(cjk);
  return out;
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

module.exports = {
  newId, clamp, sleep, deepMerge, ensureDir, readJsonSafe, atomicWriteJson, atomicWriteFile,
  tokenize, countWords, hashString, mulberry32, pick, truncate, formatBytes, CJK_RE,
};
