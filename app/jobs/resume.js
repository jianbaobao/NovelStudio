'use strict';
const fs = require('fs');
const path = require('path');
const { ensureDir } = require('../util/core.js');

/**
 * 断点续传记录：把「这次发布还剩哪些章」落盘。
 * 任务中途崩溃/被停止/关应用，下次启动还能接着传，不用自己记还剩几章。
 * 文件很小，直接整体读写。
 */
class ResumeStore {
  constructor(filePath) {
    this.file = filePath || path.join(process.cwd(), 'resume.json');
  }

  _read() {
    try {
      const raw = fs.readFileSync(this.file, 'utf8');
      const j = JSON.parse(raw);
      return j && typeof j === 'object' ? j : null;
    } catch (e) {
      return null;
    }
  }

  /** 读取当前记录；过期（默认 24 小时）或已完成返回 null */
  get(opts) {
    const maxAgeMs = Number(opts && opts.maxAgeMs) > 0 ? Number(opts.maxAgeMs) : 24 * 3600 * 1000;
    const r = this._read();
    if (!r || !r.projectId) return null;
    if (r.finished) return null;
    if (!Array.isArray(r.remaining) || !r.remaining.length) return null;
    if (r.updatedAt && Date.now() - r.updatedAt > maxAgeMs) return null;
    return r;
  }

  /** 落盘一条记录（remaining 为空 / finished=true 时自动清掉） */
  save(rec) {
    try {
      if (!rec || !rec.projectId || rec.finished || !Array.isArray(rec.remaining) || !rec.remaining.length) {
        this.clear();
        return null;
      }
      ensureDir(path.dirname(this.file));
      const out = {
        projectId: rec.projectId,
        platform: rec.platform || 'fanqie',
        platformTitle: rec.platformTitle || '',
        bodyMode: rec.bodyMode || 'paste',
        total: Number(rec.total) || rec.remaining.length,
        remaining: rec.remaining.map(function (n) { return Number(n) || 0; }).filter(Boolean),
        updatedAt: Date.now(),
        finished: false,
      };
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(out, null, 2), 'utf8');
      fs.renameSync(tmp, this.file);
      return out;
    } catch (e) {
      return null;
    }
  }

  clear() {
    try { fs.unlinkSync(this.file); } catch (e) {}
    return true;
  }
}

module.exports = { ResumeStore: ResumeStore };
