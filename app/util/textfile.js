'use strict';
// 文本文件编码嗅探 / 解码 / 读取 / 内容哈希
//
// 纯 Node 模块：只用 fs / crypto / TextDecoder，无第三方依赖，也不依赖 Electron，
// 主进程与单元测试（node tests/unit.test.cjs）都可以直接 require。
//
// 判定策略（detectEncoding）：
//   1. BOM 优先：UTF-8(EF BB BF) / UTF-16LE(FF FE) / UTF-16BE(FE FF)
//   2. 无 BOM 的 UTF-16 兜底：纯 ASCII 文本写成 UTF-16 时会出现大量 0x00，
//      按 NUL 落在奇数位还是偶数位猜 utf-16le / utf-16be
//   3. 严格 UTF-8：new TextDecoder('utf-8', { fatal: true })
//   4. 第 3 步失败，或解出的 U+FFFD 占比过高 → 退到 gb18030（GBK/GB2312 的超集）
//   4.5 utf-8 / gb18030 都严格解码失败时，最后试一次无 BOM 的 UTF-16
//      （中文内容几乎不含 0x00，NUL 启发式抓不到；用「像不像正常文本」把关）
//   5. 全都失败 → 宽松 UTF-8 兜底（U+FFFD 顶替坏字节，永不抛错）
//
// 所有对外文本都做了：剥掉行首 BOM + 换行归一（\r\n、单独的 \r → \n）。

const fs = require('fs');
const crypto = require('crypto');

const BOM_UTF8 = Buffer.from([0xef, 0xbb, 0xbf]);
const BOM_UTF16LE = Buffer.from([0xff, 0xfe]);
const BOM_UTF16BE = Buffer.from([0xfe, 0xff]);

/** U+FFFD（替换字符）占比超过该阈值即认为不是这条编码 */
const MAX_REPLACEMENT_RATIO = 0.01;

const ENCODING_LABELS = {
  'utf-8': 'UTF-8',
  'utf-16le': 'UTF-16LE',
  'utf-16be': 'UTF-16BE',
  'gb18030': 'GB18030',
  gbk: 'GBK',
};

function TextDecoderImpl() {
  if (typeof TextDecoder === 'function') return TextDecoder;
  // 极老 Node 的 global 没有 TextDecoder，退回 util 版本
  return require('util').TextDecoder;
}

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (typeof input === 'string') return Buffer.from(input, 'utf8');
  if (input instanceof Uint8Array) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  throw new TypeError('只接受 Buffer / Uint8Array / ArrayBuffer / string');
}

function startsWith(buf, seq) {
  if (buf.length < seq.length) return false;
  for (let i = 0; i < seq.length; i++) if (buf[i] !== seq[i]) return false;
  return true;
}

function stripBom(text) {
  return text && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function normalizeNewlines(text) {
  return String(text === null || text === undefined ? '' : text).replace(/\r\n?/g, '\n');
}

function replacementRatio(text) {
  if (!text) return 0;
  let n = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === 0xfffd) n++;
  return n / text.length;
}

/** 严格（fatal=true）解码失败返回 null，绝不抛错 */
function tryDecode(buf, encoding, fatal) {
  let dec;
  try {
    dec = new (TextDecoderImpl())(encoding, { fatal: fatal !== false });
  } catch (e) {
    return null; // 当前 Node 不认识这个编码名
  }
  try {
    return dec.decode(buf);
  } catch (e) {
    return null; // fatal 模式下遇到非法字节序列
  }
}

/** 无 BOM 的 UTF-16：靠 0x00 的奇偶分布猜（纯 ASCII 写成 UTF-16 时典型） */
function guessUtf16WithoutBom(buf) {
  const n = Math.min(buf.length, 8192);
  if (n < 8) return null;
  let evenNul = 0;
  let oddNul = 0;
  for (let i = 0; i < n; i++) {
    if (buf[i] !== 0) continue;
    if (i & 1) oddNul++; else evenNul++;
  }
  if (!evenNul && !oddNul) return null;
  const half = n / 2;
  if (oddNul / half >= 0.4 && evenNul / half <= 0.02) {
    return { encoding: 'utf-16le', bom: false, score: 0.8, reason: 'nul-pattern:utf-16le' };
  }
  if (evenNul / half >= 0.4 && oddNul / half <= 0.02) {
    return { encoding: 'utf-16be', bom: false, score: 0.8, reason: 'nul-pattern:utf-16be' };
  }
  return null;
}

/** 粗判一段解码结果像不像正常文本：无替换字符 / 无 NUL / 控制字符占比极低 */
function looksLikeText(text) {
  if (!text) return false;
  const n = Math.min(text.length, 20000);
  let bad = 0;
  for (let i = 0; i < n; i++) {
    const c = text.charCodeAt(i);
    if (c === 0xfffd || c === 0) return false;
    if (c < 0x20) { if (c !== 0x09 && c !== 0x0a && c !== 0x0d) bad++; }
    else if (c >= 0x7f && c <= 0x9f) bad++;
  }
  return bad / n < 0.01;
}

function encodingLabel(encoding) {
  const key = String(encoding || '').trim().toLowerCase();
  return ENCODING_LABELS[key] || (key ? key.toUpperCase() : 'UTF-8');
}

/**
 * 嗅探编码。
 * @returns {{encoding:string, bom:boolean, score:number, reason:string}}
 *   score：0..1 的置信度（BOM / 严格解码 = 1，启发式 / 兜底更低）
 *   reason：判定路径，排查问题用
 */
function detectEncoding(input) {
  const buf = toBuffer(input);
  if (!buf.length) return { encoding: 'utf-8', bom: false, score: 1, reason: 'empty' };

  if (startsWith(buf, BOM_UTF8)) return { encoding: 'utf-8', bom: true, score: 1, reason: 'bom:utf-8' };
  if (startsWith(buf, BOM_UTF16LE)) return { encoding: 'utf-16le', bom: true, score: 1, reason: 'bom:utf-16le' };
  if (startsWith(buf, BOM_UTF16BE)) return { encoding: 'utf-16be', bom: true, score: 1, reason: 'bom:utf-16be' };

  const guess = guessUtf16WithoutBom(buf);
  if (guess) return guess;

  const asUtf8 = tryDecode(buf, 'utf-8', true);
  if (asUtf8 !== null) {
    const bad = replacementRatio(asUtf8);
    if (bad <= MAX_REPLACEMENT_RATIO) {
      return { encoding: 'utf-8', bom: false, score: Number((1 - bad).toFixed(3)), reason: 'utf8-strict' };
    }
  }

  const asGb = tryDecode(buf, 'gb18030', true);
  if (asGb !== null) {
    const bad = replacementRatio(asGb);
    const clean = bad <= MAX_REPLACEMENT_RATIO;
    return {
      encoding: 'gb18030',
      bom: false,
      score: clean ? 0.9 : 0.6,
      reason: asUtf8 === null ? 'gb18030-strict' : 'gb18030-strict-after-utf8-noise',
    };
  }

  // 4.5) 无 BOM 的 UTF-16（中文内容 NUL 很少，NUL 启发式抓不到）：
  //      utf-8 / gb18030 都严格解码失败时，最后试一次 utf-16，用「像不像文本」把关
  if (buf.length >= 4 && buf.length % 2 === 0) {
    for (const enc of ['utf-16le', 'utf-16be']) {
      const as16 = tryDecode(buf, enc, true);
      if (as16 !== null && looksLikeText(as16)) {
        return { encoding: enc, bom: false, score: 0.5, reason: 'utf16-strict-after-utf8-and-gb18030-failed' };
      }
    }
  }

  return { encoding: 'utf-8', bom: false, score: 0, reason: 'utf8-loose-fallback' };
}

/**
 * 解码 Buffer（不做落盘）。
 * @returns {{text:string, encoding:string, bom:boolean}}  文本已归行、已去 BOM
 */
function decodeBuffer(input) {
  const buf = toBuffer(input);
  const det = detectEncoding(buf);
  let text = tryDecode(buf, det.encoding, true);
  if (text === null) text = tryDecode(buf, det.encoding, false);
  if (text === null) text = '';
  return { text: normalizeNewlines(stripBom(text)), encoding: det.encoding, bom: det.bom };
}

/**
 * 读文件 + 解码。
 * @returns {{text:string, encoding:string, bom:boolean, bytes:number, invalid:boolean}}
 *   invalid=true 表示 utf-8 与 gb18030 都严格解码失败（text 是宽松兜底的结果）
 */
function readTextFile(filePath) {
  const buf = fs.readFileSync(filePath);
  const bytes = buf.length;
  if (!bytes) return { text: '', encoding: 'utf-8', bom: false, bytes: 0, invalid: false };

  const det = detectEncoding(buf);
  let encoding = det.encoding;
  let text = tryDecode(buf, encoding, true);
  let invalid = false;

  if (text === null) {
    if (!det.bom && (encoding === 'utf-8' || encoding === 'gb18030')) {
      // 另一种编码再试一次（BOM 已确定编码时不做这件事，避免把 UTF-16 解成乱码）
      const other = encoding === 'gb18030' ? 'utf-8' : 'gb18030';
      const alt = tryDecode(buf, other, true);
      if (alt !== null) { text = alt; encoding = other; }
    }
    if (text === null) {
      invalid = true;
      text = tryDecode(buf, encoding, false);
      if (text === null) text = '';
    }
  }

  return {
    text: normalizeNewlines(stripBom(text)),
    encoding,
    bom: det.bom,
    bytes,
    invalid,
  };
}

/** 哈希前的内容归一：换行统一成 \n，去掉首尾空白 */
function normalizeForHash(text) {
  return normalizeNewlines(text).trim();
}

/** 内容指纹：sha256 十六进制小写 */
function hashText(text) {
  return crypto.createHash('sha256').update(normalizeForHash(text), 'utf8').digest('hex');
}

module.exports = {
  detectEncoding,
  decodeBuffer,
  readTextFile,
  hashText,
  normalizeForHash,
  normalizeNewlines,
  encodingLabel,
  ENCODING_LABELS,
  MAX_REPLACEMENT_RATIO,
};
