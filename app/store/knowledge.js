'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const { tokenize, readJsonSafe, atomicWriteJson, ensureDir, truncate, formatBytes } = require('../util/core.js');

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.json', '.csv', '.yml', '.yaml']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.svn', '__pycache__', '.idea', '.vscode', '_tmp', 'dist', 'build']);

/** 目录名 → 分类（知识库的分区语义） */
const DIR_CATEGORY = [
  [/01[-_]写作技法/, '写作技法'],
  [/02[-_]风格分类/, '风格档案'],
  [/03[-_]结构模型/, '结构模型'],
  [/04[-_]人物塑造/, '人物塑造'],
  [/05[-_]设定体系/, '设定体系'],
  [/06[-_]爽点与追推|06[-_]爽点与追读/, '爽点追读'],
  [/07[-_]合规与平台/, '合规平台'],
  [/08[-_]全网检索/, '外部情报'],
  [/提炼-/, '提炼卡'],
  [/语料库|语料/, '语料'],
  [/脚本|_tools/, '脚本工具'],
  [/参考书|拆解/, '参考书拆解'],
];

function categoryOf(relPath) {
  const norm = String(relPath).replace(/\\/g, '/');
  for (let i = 0; i < DIR_CATEGORY.length; i++) {
    if (DIR_CATEGORY[i][0].test(norm)) return DIR_CATEGORY[i][1];
  }
  return '未分类';
}

const STOP = new Set(['的', '了', '是', '在', '和', '与', '也', '就', '都', '而', '及', '着', '或', '一个', '我们', '你们', '他们', '这个', '那个', '如果', '因为', '所以', '但是', '可以', '需要', '不是', '没有', '通过']);

/** 只读文件头若干字节，避免把十几 MB 的语料整本读进来 */
async function readHead(file, maxBytes) {
  const fsp = fs.promises;
  let fh = null;
  try {
    fh = await fsp.open(file, 'r');
    const buf = Buffer.allocUnsafe(maxBytes);
    const res = await fh.read(buf, 0, maxBytes, 0);
    return buf.toString('utf8', 0, res.bytesRead);
  } catch (e) {
    return null;
  } finally {
    if (fh) { try { await fh.close(); } catch (e) {} }
  }
}

function profileText(text, cap) {
  const body = text.length > cap ? text.slice(0, cap) : text;
  const toks = tokenize(body);
  const tf = Object.create(null);
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.length < 2 || STOP.has(t)) continue;
    tf[t] = (tf[t] || 0) + 1;
  }
  const entries = Object.keys(tf).map(function (k) { return [k, tf[k]]; });
  entries.sort(function (a, b) { return b[1] - a[1] || (a[0] < b[0] ? -1 : 1); });
  const top = Object.create(null);
  for (let i = 0; i < entries.length && i < 48; i++) top[entries[i][0]] = entries[i][1];
  return { tokens: toks.length, terms: top };
}

class KnowledgeIndex extends EventEmitter {
  constructor(dataDir, logger, settings) {
    super();
    this.logger = logger;
    this.settings = settings;
    this.dir = ensureDir(path.join(dataDir, 'kb'));
    this.file = path.join(this.dir, 'index.json');
    this.maxFileMB = 12;
    // 画像只取文件头：64KB 足够提取主题词，且能把万级文件的建索引压进十几秒
    this.capChars = 64 * 1024;
    this.concurrency = 16;
    this.roots = [];
    this.files = [];
    this.builtAt = 0;
    this._postings = null;
    this._loaded = false;
  }

  /** 索引文件可能几 MB，启动时不必读——第一次用到再加载 */
  _ensureLoaded() {
    if (this._loaded) return;
    this._loaded = true;
    const saved = readJsonSafe(this.file, null);
    this.roots = (saved && saved.roots) || [];
    this.files = (saved && saved.files) || [];
    this.builtAt = (saved && saved.builtAt) || 0;
  }

  load() { this._loaded = false; this._ensureLoaded(); }

  save() {
    atomicWriteJson(this.file, { roots: this.roots, files: this.files, builtAt: this.builtAt });
  }

  listRoots() { this._ensureLoaded(); return this.roots; }

  addRoot(dir, name) {
    this._ensureLoaded();
    const abs = path.resolve(dir);
    if (!fs.existsSync(abs)) throw new Error('目录不存在：' + abs);
    const stat = fs.statSync(abs);
    if (!stat.isDirectory()) throw new Error('不是目录：' + abs);
    if (this.roots.some(function (r) { return r.path.toLowerCase() === abs.toLowerCase(); })) {
      throw new Error('该目录已经挂载过了');
    }
    const root = {
      id: 'kb_' + Date.now().toString(36),
      name: name || path.basename(abs),
      path: abs,
      addedAt: Date.now(),
      fileCount: 0,
    };
    this.roots.push(root);
    this.save();
    return root;
  }

  removeRoot(id) {
    this._ensureLoaded();
    this.roots = this.roots.filter(function (r) { return r.id !== id; });
    this.files = this.files.filter(function (f) { return f.rootId !== id; });
    this._postings = null;
    this.save();
    return true;
  }

  /** 遍历挂载目录，建立文件级画像（只读，不复制不改动） */
  async scan(opts) {
    opts = opts || {};
    this._ensureLoaded();
    const onProgress = opts.onProgress || function () {};
    const roots = this.roots;
    if (!roots.length) return { files: 0, chars: 0, ms: 0, roots: 0 };
    const started = Date.now();
    const old = new Map();
    this.files.forEach(function (f) { old.set(f.abs, f); });
    let bytes = 0;

    // 1) 先把候选文件列出来（readdir 很快，不读内容）
    const tasks = [];
    for (let ri = 0; ri < roots.length; ri++) {
      const root = roots[ri];
      const stack = [root.path];
      while (stack.length) {
        const dir = stack.pop();
        let entries = [];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { continue; }
        for (let i = 0; i < entries.length; i++) {
          const ent = entries[i];
          const abs = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
            stack.push(abs);
            continue;
          }
          const ext = path.extname(ent.name).toLowerCase();
          if (!TEXT_EXT.has(ext)) continue;
          let st = null;
          try { st = fs.statSync(abs); } catch (e) { continue; }
          if (!st || st.size > this.maxFileMB * 1024 * 1024) continue;
          tasks.push({ abs: abs, name: ent.name, ext: ext, size: st.size, mtime: st.mtimeMs, root: root });
        }
      }
    }

    // 2) 并发读取 + 取词（未改动的文件直接复用上次画像）
    const out = new Array(tasks.length);
    let next = 0;
    let done = 0;
    let scanned = 0;
    const self = this;
    const worker = async function () {
      for (;;) {
        const i = next++;
        if (i >= tasks.length) return;
        const t = tasks[i];
        scanned++;
        const cached = old.get(t.abs);
        if (cached && cached.mtime === t.mtime && cached.size === t.size) {
          out[i] = cached;
          bytes += t.size;
          done++;
          continue;
        }
        const text = await readHead(t.abs, self.capChars);
        if (text === null) { out[i] = null; done++; continue; }
        const prof = profileText(text, self.capChars);
        const rel = path.relative(t.root.path, t.abs);
        // 只读了文件头，超过采样上限时按字节数估算全文长度，避免统计虚低
        const fullChars = t.size <= self.capChars
          ? text.length
          : Math.round(t.size / ((t.ext === '.json' || t.ext === '.csv') ? 1.6 : 2.7));
        out[i] = {
          id: 'f_' + (i + 1).toString(36) + '_' + t.mtime.toString(36),
          rootId: t.root.id,
          rel: rel,
          abs: t.abs,
          name: t.name,
          ext: t.ext,
          size: t.size,
          mtime: t.mtime,
          chars: fullChars,
          tokens: prof.tokens,
          terms: prof.terms,
          category: categoryOf(rel),
          title: t.name.replace(/\.[^.]+$/, ''),
        };
        bytes += t.size;
        done++;
        if (done % 60 === 0) onProgress({ scanned: done, files: done, bytes: bytes });
      }
    };
    const pool = [];
    for (let i = 0; i < this.concurrency; i++) pool.push(worker());
    await Promise.all(pool);
    const kept = out.filter(Boolean);
    out.length = 0;
    kept.forEach(function (f) { out.push(f); });

    // 同一主题常同时存在 raw/xxx.json 与 xxx.md（内容相同的抓取结果），
    // 索引时保留两者，但检索时只暴露可读的 .md，避免结果成对重复。
    const mdByBase = new Map();
    out.forEach(function (f) {
      if (f.ext === '.md') mdByBase.set(path.basename(f.rel, '.md'), true);
    });
    out.forEach(function (f) {
      if (f.ext === '.json' && /[\\/]raw[\\/]/.test(f.rel) && mdByBase.has(path.basename(f.rel, '.json'))) {
        f.hidden = true;
      }
    });

    this.files = out;
    this.builtAt = Date.now();
    this._postings = null;
    this.roots.forEach(function (r) {
      r.fileCount = out.filter(function (f) { return f.rootId === r.id; }).length;
    });
    this.save();
    const res = { files: out.length, chars: out.reduce(function (s, f) { return s + f.chars; }, 0), bytes: bytes, ms: Date.now() - started, roots: roots.length };
    if (this.logger) this.logger.ok('kb', '知识库索引完成：' + res.files + ' 个文件 · ' + formatBytes(bytes) + ' · ' + res.ms + 'ms');
    onProgress({ done: true, files: out.length, ms: res.ms });
    return res;
  }

  _ensurePostings() {
    this._ensureLoaded();
    if (this._postings) return this._postings;
    const postings = new Map();
    let totalLen = 0;
    for (let i = 0; i < this.files.length; i++) {
      const f = this.files[i];
      totalLen += f.tokens || 1;
      const terms = f.terms || {};
      for (const term in terms) {
        let post = postings.get(term);
        if (!post) { post = []; postings.set(term, post); }
        post.push(i, terms[term]);   // 扁平存 [文件号, 词频, ...]
      }
    }
    this._postings = { postings: postings, N: this.files.length, avgdl: this.files.length ? totalLen / this.files.length : 1 };
    return this._postings;
  }

  search(query, opts) {
    this._ensureLoaded();
    opts = opts || {};
    const k = opts.k || 20;
    const idx = this._ensurePostings();
    const q = Array.from(new Set(tokenize(String(query || ''))));
    if (!q.length || !idx.N) return [];
    const k1 = 1.2, b = 0.75;
    const scores = new Map();
    for (let qi = 0; qi < q.length; qi++) {
      const post = idx.postings.get(q[qi]);
      if (!post) continue;
      const df = post.length / 2;
      const idf = Math.log(1 + (idx.N - df + 0.5) / (df + 0.5));
      for (let pi = 0; pi < post.length; pi += 2) {
        const fi = post[pi], tf = post[pi + 1];
        const f = this.files[fi];
        if (f.hidden) continue;
        if (opts.category && f.category !== opts.category) continue;
        const len = f.tokens || 1;
        const s = idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (len / idx.avgdl)));
        scores.set(fi, (scores.get(fi) || 0) + s);
      }
    }
    const arr = Array.from(scores.entries()).sort(function (a, b2) { return b2[1] - a[1]; }).slice(0, k);
    return arr.map(function (p) {
      const f = this.files[p[0]];
      return { score: Number(p[1].toFixed(3)), id: f.id, name: f.name, rel: f.rel, abs: f.abs, category: f.category, chars: f.chars, ext: f.ext };
    }, this);
  }

  /** 从命中文件里抓取与查询相关的段落 */
  snippets(fileId, query, maxChars) {
    this._ensureLoaded();
    const f = this.files.find(function (x) { return x.id === fileId; });
    if (!f) return '';
    let text = '';
    try { text = fs.readFileSync(f.abs, 'utf8'); } catch (e) { return ''; }
    // 抓取回来的 json 直接看是一堆键值，先把可读字段拼成文本再抽段落
    if (f.ext === '.json') {
      try {
        const j = JSON.parse(text);
        const parts = [];
        if (j.query) parts.push('检索词：' + j.query);
        if (Array.isArray(j.results)) {
          j.results.forEach(function (r) {
            parts.push([r.title, r.summary, r.excerpt].filter(Boolean).join('\n'));
          });
        }
        if (parts.length) text = parts.join('\n\n');
      } catch (e) { /* 非预期结构就按原文处理 */ }
    }
    const terms = Array.from(new Set(tokenize(String(query || ''))));
    if (!terms.length) return truncate(text, maxChars || 400);
    const paras = text.split(/\n{2,}|\r\n\r\n/).map(function (s) { return s.trim(); }).filter(Boolean);
    const scored = paras.map(function (p) {
      let s = 0;
      for (let i = 0; i < terms.length; i++) if (p.indexOf(terms[i]) >= 0) s++;
      return { p: p, s: s };
    }).filter(function (x) { return x.s > 0; }).sort(function (a, b) { return b.s - a.s; }).slice(0, 3);
    if (!scored.length) return truncate(text, maxChars || 400);
    return truncate(scored.map(function (x) { return x.p; }).join('\n'), maxChars || 600);
  }

  /** 写作时的参考片段：先按题材/查询找文件，再抽段落 */
  references(opts) {
    opts = opts || {};
    const query = [opts.genre || '', opts.query || ''].join(' ').trim();
    if (!this.files.length || !query) return [];
    const hits = this.search(query, { k: opts.count || 3 });
    return hits.map(function (h) {
        return { text: this.snippets(h.id, query, 420), name: h.name, category: h.category, rel: h.rel, source: 'kb' };
      }, this).filter(function (x) { return x.text; });
  }

  stats() {
    this._ensureLoaded();
    const byCat = {};
    const byExt = {};
    let chars = 0;
    let bytes = 0;
    this.files.forEach(function (f) {
      byCat[f.category] = (byCat[f.category] || 0) + 1;
      byExt[f.ext] = (byExt[f.ext] || 0) + 1;
      chars += f.chars || 0;
      bytes += f.size || 0;
    });
    return {
      roots: this.roots.length,
      files: this.files.length,
      chars: chars,
      bytes: bytes,
      builtAt: this.builtAt,
      byCategory: byCat,
      byExt: byExt,
    };
  }

  list(opts) {
    this._ensureLoaded();
    opts = opts || {};
    const q = opts.query ? String(opts.query).toLowerCase() : '';
    const cat = opts.category || '';
    return this.files
      .filter(function (f) {
        if (f.hidden) return false;
        if (cat && f.category !== cat) return false;
        if (!q) return true;
        return (f.name + ' ' + f.rel).toLowerCase().indexOf(q) >= 0;
      })
      .slice(0, opts.limit || 500)
      .map(function (f) {
        return { id: f.id, name: f.name, rel: f.rel, abs: f.abs, category: f.category, ext: f.ext, chars: f.chars, size: f.size };
      });
  }
}

module.exports = { KnowledgeIndex, categoryOf, TEXT_EXT };
