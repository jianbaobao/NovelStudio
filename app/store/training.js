'use strict';
const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');
const {
  newId, readJsonSafe, atomicWriteJson, atomicWriteFile, ensureDir, countWords,
  tokenize, truncate, formatBytes,
} = require('../util/core.js');
const { hashText, encodingLabel } = require('../util/textfile.js');

const GENRES = {
  玄幻仙侠: ['灵气', '灵根', '修士', '宗门', '长老', '丹药', '功法', '妖兽', '元婴', '金丹', '筑基', '渡劫', '飞升', '剑修', '道侣', '秘境', '法宝', '神识', '仙尊', '魔道', '灵兽', '打坐', '丹田', '天劫', '仙人'],
  都市异能: ['都市', '公司', '集团', '总裁', '董事长', '豪车', '地铁', '咖啡', '酒吧', '同学', '校园', '老板', '客户', '合同', '银行卡', '出租屋', '外卖', '直播', '同事', '面试', '股票', '别墅'],
  科幻末世: ['飞船', '星际', '舰队', '机甲', '基因', '空间站', '虫族', '末世', '丧尸', '辐射', '避难所', '变异', '联邦', '战舰', '量子', '人工智能', '赛博', '实验体', '星球'],
  悬疑灵异: ['尸体', '凶案', '现场', '刑警', '法医', '线索', '嫌疑', '诡异', '阴森', '诅咒', '鬼', '祠堂', '棺', '报案', '血迹', '解剖', '真相', '凶手', '失踪', '档案'],
  历史军事: ['将军', '皇帝', '朝廷', '太子', '宰相', '兵符', '粮草', '战马', '城池', '边关', '太监', '御史', '王朝', '烽火', '诏书', '军帐', '刀锋'],
  游戏竞技: ['副本', '公会', '装备', '技能', '等级', '排位', '团战', '玩家', '服务器', '教练', '比分', '赛场', '野怪', '转职', '面板'],
  言情甜宠: ['心跳', '拥抱', '亲吻', '告白', '男友', '女友', '结婚', '婚约', '眼泪', '暗恋', '撒娇', '分手', '约会', '害羞', '喜欢', '偏爱', '心动'],
  古言宅斗: ['妃', '姨娘', '嫡女', '庶女', '太后', '皇嗣', '宅斗', '侧妃', '娘家', '嫡母', '妾室', '嬷嬷', '府邸', '赐婚'],
};

const TROPES = {
  系统流: ['系统', '面板', '叮', '签到', '任务奖励', '宿主', '属性点'],
  重生流: ['重生', '上一世', '前世', '睁开眼', '回到', '记忆碎片'],
  穿越流: ['穿越', '魂穿', '异世界', '醒来发现', '陌生的世界'],
  无敌流: ['无敌', '碾压', '随手', '不屑', '轻松碾碎'],
  打脸流: ['打脸', '震惊', '哗然', '目瞪口呆', '全场寂静', '不敢相信', '脸色惨白'],
  升级流: ['突破', '晋升', '连升', '境界', '瓶颈', '一层', '战力飙升'],
  种田经营: ['种地', '养殖', '开店', '生意', '银两', '账本', '客源'],
  双强对抗: ['对峙', '底牌', '棋逢对手', '博弈', '势均力敌'],
};

function splitParagraphs(text) {
  if (text === null || text === undefined) return [];
  return String(text).replace(/\r\n/g, '\n').split(/\n+/).map(s => s.trim()).filter(Boolean);
}

function chunkText(text, size = 520) {
  if (text === null || text === undefined) return [];
  const paras = splitParagraphs(text);
  const chunks = [];
  let buf = '';
  const flush = () => { if (buf) { chunks.push(buf); buf = ''; } };
  for (let p of paras) {
    // 超长段落先按句读硬切，避免整篇无空行的 txt 只生成一个巨大片段
    while (p.length > size) {
      const win = p.slice(0, size);
      const m = win.match(/[。！？；!?;…”"][^。！？；!?;…”"]*$/);
      const cut = m && m.index > size * 0.5 ? m.index + 1 : size;
      flush();
      chunks.push(p.slice(0, cut));
      p = p.slice(cut);
    }
    if ((buf + p).length > size && buf) flush();
    buf += (buf ? '\n' : '') + p;
  }
  flush();
  if (!chunks.length && String(text).trim()) chunks.push(String(text).slice(0, size));
  return chunks;
}

function countHits(text, words) {
  let n = 0;
  for (const w of words) {
    let idx = 0;
    while ((idx = text.indexOf(w, idx)) >= 0) { n++; idx += w.length; }
  }
  return n;
}

function classify(text, threshold = 0.22) {
  const sample = String(text).slice(0, 40000);
  const n = Math.max(1000, sample.length);
  const scores = {};
  let total = 0;
  for (const [genre, words] of Object.entries(GENRES)) {
    const hits = countHits(sample, words);
    const density = (hits / n) * 1000;
    const score = Math.min(1, density / 6);
    scores[genre] = Number(score.toFixed(3));
    total += score;
  }
  const sorted = Object.entries(scores).sort((a, b) => b[1] - a[1]);
  const [topGenre, topScore] = sorted[0] || ['综合素材', 0];
  const confidence = total > 0 ? Number((topScore / total).toFixed(3)) : 0;
  const genre = topScore >= threshold ? topGenre : '综合素材';
  const tags = [];
  for (const [trope, words] of Object.entries(TROPES)) {
    const hits = countHits(sample, words);
    if (hits >= 3) tags.push({ tag: trope, hits });
  }
  tags.sort((a, b) => b.hits - a.hits);
  return {
    genre,
    confidence,
    genreScores: scores,
    tags: tags.slice(0, 5).map(t => t.tag),
    tagDetail: tags.slice(0, 5),
  };
}

function styleProfile(text) {
  const t = String(text || '');
  const chars = t.length || 1;
  const sentences = t.split(/[。！？!?…]+/).filter(s => s.trim().length);
  const paras = splitParagraphs(t);
  const quotes = (t.match(/“[^”]*”/g) || []).concat(t.match(/"[^"\n]*"/g) || []);
  const dialogueChars = quotes.join('').length;
  const avgSentence = sentences.length ? chars / sentences.length : 0;
  const avgPara = paras.length ? chars / paras.length : 0;
  return {
    chars: countWords(t),
    sentences: sentences.length,
    paragraphs: paras.length,
    avgSentence: Number(avgSentence.toFixed(1)),
    avgParagraph: Number(avgPara.toFixed(1)),
    dialogueRatio: Number((dialogueChars / chars).toFixed(3)),
    exclamationRate: Number(((t.match(/[！!]/g) || []).length / sentences.length || 0).toFixed(3)),
    questionRate: Number(((t.match(/[？?]/g) || []).length / sentences.length || 0).toFixed(3)),
    uniqueCharRatio: Number((new Set(t.replace(/\s/g, '')).size / chars).toFixed(3)),
  };
}

function heuristicSummary(text, cls) {
  const first = splitParagraphs(text).slice(0, 3).join(' ');
  const label = cls.genre === '综合素材' ? '通用写作素材' : cls.genre + '题材素材';
  const tagStr = cls.tags.length ? '，含' + cls.tags.join('、') + '元素' : '';
  return label + tagStr + '。开篇：' + truncate(first, 90);
}

class TrainingDB extends EventEmitter {
  constructor(dataDir, logger, settings) {
    super();
    this.logger = logger;
    this.settings = settings;
    this.dir = ensureDir(path.join(dataDir, 'training'));
    this.chunkDir = ensureDir(path.join(this.dir, 'chunks'));
    this.metaFile = path.join(this.dir, 'docs.json');
    this.docs = readJsonSafe(this.metaFile, []) || [];
    this.index = null;
    // docId -> 内容 sha256；_hashLookup 是它的反向表（hash -> docId），导入去重用
    this.hashIndex = new Map();
    this._hashLookup = new Map();
    this._rebuildHashIndex();
  }

  /** 从 docs 里已有的 doc.hash 重建内存映射（重启后照样能去重） */
  _rebuildHashIndex() {
    this.hashIndex = new Map();
    this._hashLookup = new Map();
    for (const d of this.docs) {
      if (!d || !d.id || !d.hash) continue;
      this.hashIndex.set(d.id, d.hash);
      if (!this._hashLookup.has(d.hash)) this._hashLookup.set(d.hash, d.id);
    }
  }

  /** 按内容哈希查已有文档（没有则返回 null） */
  findByHash(hash) {
    const id = this._hashLookup.get(String(hash || ''));
    if (!id) return null;
    return this.docs.find(d => d.id === id) || null;
  }

  save() { atomicWriteJson(this.metaFile, this.docs); }
  list() {
    return this.docs.map(d => ({
      id: d.id, name: d.name, source: d.source, bytes: d.bytes, chars: d.chars,
      importedAt: d.importedAt, category: d.category, confidence: d.confidence,
      tags: d.tags, summary: d.summary, status: d.status, chunks: d.chunkCount || 0,
      engine: d.engine, stats: d.stats,
      encoding: d.encoding || '', encodingLabel: d.encoding ? (d.encodingLabel || encodingLabel(d.encoding)) : '',
      hash: d.hash || '',
    })).sort((a, b) => b.importedAt - a.importedAt);
  }
  get(id) { return this.docs.find(d => d.id === id) || null; }
  chunks(id) { return readJsonSafe(path.join(this.chunkDir, id + '.json'), []) || []; }

  /**
   * 导入一篇素材。
   * @param {{name:string, content:string, source?:string, bytes?:number, hash?:string, encoding?:string}} opts
   *   hash：内容指纹（一般由 util/textfile.js 的 hashText 给出；不传则内部现算）
   *   encoding：源文件编码标识，如 'utf-8' / 'gb18030' / 'utf-16le'
   * @returns 新文档；若内容哈希已存在，返回已有文档并带 duplicated: true（不入库、不重复分段、不动索引）
   */
  importText({ name, content, source = 'file', bytes, hash, encoding }) {
    if (!content || !content.trim()) throw new Error('文件内容为空');
    const text = String(content);
    const contentHash = String(hash || '').trim() || hashText(text);

    const dupId = this._hashLookup.get(contentHash);
    if (dupId) {
      const existing = this.docs.find(d => d.id === dupId);
      if (existing) {
        if (this.logger) this.logger.info('db', '跳过重复素材 ' + name + '（与已有的 ' + existing.name + ' 内容相同）');
        return Object.assign({}, existing, { duplicated: true });
      }
      this._hashLookup.delete(contentHash); // docs 与索引不一致时自愈
    }

    const id = newId('doc');
    const maxChars = 8_000_000;
    const body = text.length > maxChars ? text.slice(0, maxChars) : text;
    const cls = classify(body, this.settings.get('db.classifyThreshold', 0.22));
    const stats = styleProfile(body);
    const chunks = chunkText(body, this.settings.get('db.chunkSize', 520));
    atomicWriteFile(path.join(this.chunkDir, id + '.json'), JSON.stringify(chunks));
    const doc = {
      id, name, source, bytes: bytes || Buffer.byteLength(body, 'utf8'),
      chars: body.length, importedAt: Date.now(),
      category: cls.genre, confidence: cls.confidence, genreScores: cls.genreScores,
      tags: cls.tags, stats, chunkCount: chunks.length,
      summary: heuristicSummary(body, cls),
      engine: 'heuristic', status: 'analyzed',
      encoding: String(encoding || 'utf-8'),
      encodingLabel: encodingLabel(encoding || 'utf-8'),
      hash: contentHash,
    };
    this.docs.unshift(doc);
    this.hashIndex.set(id, contentHash);
    if (!this._hashLookup.has(contentHash)) this._hashLookup.set(contentHash, id);
    this.index = null; // 语料变了，旧索引立即失效
    this.save();
    this.emit('change', { type: 'import', id });
    if (this.logger) this.logger.ok('db', '导入素材 ' + name + ' · ' + formatBytes(doc.bytes) + ' · 归类 ' + doc.category);
    return doc;
  }

  importFiles(list) {
    const out = [];
    for (const f of list) out.push(this.importText(f));
    return out;
  }

  /** 用 LLM 深度分析：摘要 / 分类修正 / 标签 / 可复用技法 */
  async analyzeWithAI(id, ai) {
    const doc = this.get(id);
    if (!doc) throw new Error('文档不存在');
    const chunks = this.chunks(id);
    const sample = chunks.slice(0, 6).join('\n');
    const res = await ai.analyzeMaterial({ name: doc.name, sample, category: doc.category, stats: doc.stats });
    doc.category = res.category || doc.category;
    doc.tags = Array.from(new Set([...(res.tags || []), ...(doc.tags || [])])).slice(0, 8);
    doc.summary = res.summary || doc.summary;
    doc.techniques = res.techniques || [];
    doc.engine = res.engine || 'api';
    doc.status = 'analyzed';
    doc.analyzedAt = Date.now();
    this.index = null; // 分类可能被修正，索引里的 category 也要重建
    this.save();
    this.emit('change', { type: 'analyze', id });
    return doc;
  }

  remove(id) {
    this.docs = this.docs.filter(d => d.id !== id);
    const removedHash = this.hashIndex.get(id);
    this.hashIndex.delete(id);
    if (removedHash && this._hashLookup.get(removedHash) === id) this._hashLookup.delete(removedHash);
    try { fs.unlinkSync(path.join(this.chunkDir, id + '.json')); } catch (e) {}
    this.index = null; // 语料变了，旧索引立即失效
    this.save();
    this.emit('change', { type: 'remove', id });
  }

  /**
   * 异步重建索引：并发读分片 + 每篇让出事件循环。
   * 大库（上千篇素材）时同步 buildIndex 会把主进程卡住，这个方法全程不阻塞 UI。
   */
  async buildIndexAsync(opts) {
    opts = opts || {};
    const onProgress = opts.onProgress || function () {};
    if (this._building) return this._building;
    const self = this;
    this._building = (async function () {
      const started = Date.now();
      const postings = new Map();
      const meta = [];
      let totalLen = 0;
      const docs = self.docs.slice();
      const total = docs.length;
      let cursor = 0;
      let done = 0;
      const fsp = fs.promises;

      const worker = async function () {
        for (;;) {
          const i = cursor++;
          if (i >= total) return;
          const doc = docs[i];
          let chunks = [];
          try {
            chunks = JSON.parse(await fsp.readFile(path.join(self.chunkDir, doc.id + '.json'), 'utf8'));
          } catch (e) { chunks = []; }
          if (Array.isArray(chunks)) {
            for (let ci = 0; ci < chunks.length; ci++) {
              const toks = tokenize(chunks[ci]);
              if (!toks.length) continue;
              const tf = new Map();
              for (let k = 0; k < toks.length; k++) {
                const t = toks[k];
                tf.set(t, (tf.get(t) || 0) + 1);
              }
              const idx = meta.length;
              totalLen += toks.length;
              meta.push({ docId: doc.id, chunk: ci, len: toks.length, preview: truncate(chunks[ci], 120), category: doc.category, name: doc.name });
              tf.forEach(function (n, t) {
                let post = postings.get(t);
                if (!post) { post = []; postings.set(t, post); }
                post.push(idx, n);
              });
            }
          }
          done++;
          if (done % 5 === 0 || done === total) onProgress({ done: done, total: total, chunks: meta.length });
          // 让出事件循环：这一步是不卡界面的关键
          await new Promise(function (r) { setImmediate(r); });
        }
      };

      const pool = [];
      for (let i = 0; i < 6; i++) pool.push(worker());
      await Promise.all(pool);

      self.index = { postings: postings, meta: meta, avgdl: meta.length ? totalLen / meta.length : 1, N: meta.length, builtAt: Date.now() };
      self.emit('index', { chunks: meta.length });
      if (self.logger) self.logger.ok('db', '索引重建完成：' + meta.length + ' 个片段 · ' + (Date.now() - started) + 'ms');
      return self.index;
    })().finally(function () { self._building = null; });
    return this._building;
  }

  /** 索引没建好时先建好（写作前、检索前调用） */
  async ensureReady(opts) {
    if (this.index) return this.index;
    return this.buildIndexAsync(opts);
  }

  buildIndex() {
    const postings = new Map();
    const meta = [];
    let totalLen = 0;
    for (const doc of this.docs) {
      const chunks = this.chunks(doc.id);
      chunks.forEach((text, i) => {
        const toks = tokenize(text);
        if (!toks.length) return;
        const tf = new Map();
        for (let k = 0; k < toks.length; k++) {
          const t = toks[k];
          tf.set(t, (tf.get(t) || 0) + 1);
        }
        const idx = meta.length;
        totalLen += toks.length;
        meta.push({ docId: doc.id, chunk: i, len: toks.length, preview: truncate(text, 120), category: doc.category, name: doc.name });
        // 倒排表用扁平数组存 [片段号, 词频, 片段号, 词频, ...]：
        // 比「每个词一个 [idx,tf] 小数组」少一半对象，检索时也少一层解构
        tf.forEach((n, t) => {
          let post = postings.get(t);
          if (!post) { post = []; postings.set(t, post); }
          post.push(idx, n);
        });
      });
    }
    this.index = { postings, meta, avgdl: meta.length ? totalLen / meta.length : 1, N: meta.length, builtAt: Date.now() };
    this.emit('index', { chunks: meta.length });
    if (this.logger) this.logger.ok('db', '索引重建完成：' + meta.length + ' 个片段');
    return this.index;
  }

  /**
   * 同步取索引（检索路径用）。库里素材很多时不再同步硬建（会卡死），
   * 改为后台异步构建并先返回空索引，等构建完下一次检索就正常了。
   */
  ensureIndex() {
    if (this.index) return this.index;
    if (this._building) return { postings: new Map(), meta: [], avgdl: 1, N: 0, building: true };
    if (this.docs.length > 60) { this.buildIndexAsync().catch(function () {}); return { postings: new Map(), meta: [], avgdl: 1, N: 0, building: true }; }
    this.buildIndex();
    return this.index;
  }

  search(query, { k = 8, category } = {}) {
    const idx = this.ensureIndex();
    const q = tokenize(query);
    if (!q.length || !idx.N) return [];
    const k1 = 1.2, b = 0.75;
    const scores = new Map();
    for (const term of q) {
      const post = idx.postings.get(term);
      if (!post) continue;
      const df = post.length / 2;
      const idf = Math.log(1 + (idx.N - df + 0.5) / (df + 0.5));
      for (let pi = 0; pi < post.length; pi += 2) {
        const docIdx = post[pi];
        const tf = post[pi + 1];
        const m = idx.meta[docIdx];
        if (category && m.category !== category && m.category !== '综合素材') continue;
        const denom = tf + k1 * (1 - b + b * (m.len / idx.avgdl));
        scores.set(docIdx, (scores.get(docIdx) || 0) + idf * (tf * (k1 + 1)) / denom);
      }
    }
    return Array.from(scores.entries())
      .sort((a, b2) => b2[1] - a[1])
      .slice(0, k)
      .map(([i, score]) => ({ score: Number(score.toFixed(3)), ...idx.meta[i], text: this._chunkText(idx.meta[i].docId, idx.meta[i].chunk) }));
  }

  _chunkText(docId, i) { const c = this.chunks(docId); return c[i] || ''; }

  /** 取风格参考片段（供写作时喂给模型） */
  references({ genre, count = 4, extraQuery = '' } = {}) {
    const idx = this.ensureIndex();
    if (!idx.N) return [];
    const pool = idx.meta.filter(m => !genre || m.category === genre || m.category === '综合素材');
    if (!pool.length) return [];
    let picked = pool;
    if (extraQuery) {
      const s = this.search(extraQuery, { k: count * 2, category: genre });
      if (s.length >= count) picked = s;
    }
    const step = Math.max(1, Math.floor(picked.length / count));
    const out = [];
    for (let i = 0; i < picked.length && out.length < count; i += step) {
      const m = picked[i];
      const text = m.text || this._chunkText(m.docId, m.chunk);
      if (text) out.push({ text: truncate(text, 420), category: m.category, name: m.name });
    }
    return out;
  }

  ensureIndexManifest() {
    return {
      docs: this.docs.length,
      chars: this.docs.reduce((s, d) => s + (d.chars || 0), 0),
      categories: this.docs.reduce((acc, d) => { acc[d.category] = (acc[d.category] || 0) + 1; return acc; }, {}),
      tags: this.docs.reduce((acc, d) => { for (const t of d.tags || []) acc[t] = (acc[t] || 0) + 1; return acc; }, {}),
    };
  }
}

module.exports = { TrainingDB, classify, styleProfile, chunkText, GENRES, TROPES };
