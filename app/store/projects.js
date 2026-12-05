'use strict';
const path = require('path');
const { EventEmitter } = require('events');
const { newId, readJsonSafe, atomicWriteJson, ensureDir, countWords, truncate } = require('../util/core.js');

function emptyProject(name) {
  return {
    id: newId('prj'),
    name: name || '未命名作品',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    direction: '',
    meta: {
      title: '',
      genre: '',
      subGenre: '',
      tags: [],
      synopsis: '',
      protagonist: { name: '', identity: '', personality: '', goal: '' },
      supporting: [],
      goldenFinger: '',
      worldview: '',
      tone: '',
      cover: '',
    },
    outline: [],
    chapters: [],
    style: {
      perspective: '第三人称',
      tense: '过去时',
      pacing: '快节奏',
      dialogueRatio: 0.35,
      bannedWords: [],
      notes: '',
    },
    run: {
      chaptersPerRun: 3,
      targetWordsPerChapter: 2600,
      autoPublish: false,
      platform: 'fanqie',
      startChapter: 1,
    },
    stats: { plannedChapters: 0, writtenChapters: 0, publishedChapters: 0, totalWords: 0 },
  };
}

class ProjectStore extends EventEmitter {
  constructor(dataDir) {
    super();
    this.dir = ensureDir(path.join(dataDir, 'projects'));
    this.indexFile = path.join(this.dir, 'index.json');
    this.ids = readJsonSafe(this.indexFile, []) || [];
    this.cache = new Map();
  }
  _file(id) { return path.join(this.dir, id + '.json'); }

  list() {
    const out = [];
    for (const id of this.ids) {
      const p = this.get(id);
      if (!p) continue;
      out.push({
        id: p.id, name: p.name, title: p.meta.title, updatedAt: p.updatedAt,
        chapters: p.chapters.length,
        published: p.chapters.filter(c => c.status === 'published').length,
        words: p.stats && p.stats.totalWords || 0,
        platform: p.run.platform,
      });
    }
    return out.sort((a, b) => b.updatedAt - a.updatedAt);
  }
  get(id) {
    if (!id) return null;
    if (this.cache.has(id)) return this.cache.get(id);
    const p = readJsonSafe(this._file(id), null);
    if (p) this.cache.set(id, p);
    return p;
  }
  create(name) {
    const p = emptyProject(name);
    this.ids.unshift(p.id);
    this.cache.set(p.id, p);
    this._persist(p);
    this.saveIndex();
    this.emit('change', { type: 'created', id: p.id });
    return p;
  }
  remove(id) {
    this.ids = this.ids.filter(x => x !== id);
    this.cache.delete(id);
    try { require('fs').unlinkSync(this._file(id)); } catch (e) {}
    this.saveIndex();
    this.emit('change', { type: 'removed', id });
  }
  saveIndex() { atomicWriteJson(this.indexFile, this.ids); }
  _persist(p) {
    p.updatedAt = Date.now();
    p.stats = {
      plannedChapters: (p.outline || []).length,
      writtenChapters: (p.chapters || []).filter(c => c.content && c.content.length > 50).length,
      publishedChapters: (p.chapters || []).filter(c => c.status === 'published').length,
      totalWords: (p.chapters || []).reduce((s, c) => s + countWords(c.content || ''), 0),
    };
    atomicWriteJson(this._file(p.id), p);
  }
  update(id, patch) {
    const p = this.get(id);
    if (!p) return null;
    Object.assign(p, patch);
    this._persist(p);
    this.emit('change', { type: 'updated', id });
    return p;
  }
  upsertChapter(id, chapter) {
    const p = this.get(id);
    if (!p) return null;
    const list = p.chapters;
    const i = list.findIndex(c => c.index === chapter.index);
    if (i >= 0) list[i] = Object.assign(list[i], chapter, { updatedAt: Date.now() });
    else list.push(Object.assign({ createdAt: Date.now(), status: 'draft', content: '' }, chapter));
    list.sort((a, b) => a.index - b.index);
    this._persist(p);
    this.emit('change', { type: 'chapter', id, index: chapter.index });
    return p;
  }
  removeChapter(id, index) {
    const p = this.get(id);
    if (!p) return null;
    p.chapters = p.chapters.filter(c => c.index !== index);
    this._persist(p);
    this.emit('change', { type: 'chapter', id, index });
    return p;
  }
  nextChapterIndex(id) {
    const p = this.get(id);
    if (!p || !p.chapters.length) return 1;
    return Math.max(...p.chapters.map(c => c.index)) + 1;
  }
  /** 给 AI 用的精简上下文 */
  context(id) {
    const p = this.get(id);
    if (!p) return null;
    const chapters = p.chapters.filter(c => c.content);
    const last = chapters.slice(-2).map(c => ({ index: c.index, title: c.title, summary: c.summary, tail: truncate(c.content.slice(-600), 600) }));
    return {
      meta: p.meta, direction: p.direction, style: p.style,
      outline: p.outline, lastChapters: last,
      nextIndex: this.nextChapterIndex(id),
      writtenSummaries: chapters.map(c => ({ index: c.index, title: c.title, summary: c.summary || truncate(c.content, 120) })),
    };
  }
}

module.exports = { ProjectStore, emptyProject };
