'use strict';
const fs = require('fs');
const path = require('path');
const { ensureDir } = require('./core.js');

class Logger {
  constructor(dir) {
    this.dir = dir;
    ensureDir(dir);
    this.file = path.join(dir, 'app-' + new Date().toISOString().slice(0, 10) + '.log');
    this.ring = [];
    this.listeners = new Set();
    this._writes = 0;
    this.MAX_BYTES = 8 * 1024 * 1024; // 单日日志超 8MB 轮转一次，防止日志无限增长
  }
  _write(level, scope, msg, extra) {
    const line = { t: Date.now(), level, scope, msg: String(msg) };
    if (extra !== undefined) line.extra = extra;
    this.ring.push(line);
    if (this.ring.length > 800) this.ring.shift();
    try {
      // 每 200 次写检查一次大小，超限则把当前文件轮转成 .1（保留上一份）
      if ((++this._writes % 200) === 0) {
        const st = fs.statSync(this.file);
        if (st.size > this.MAX_BYTES) {
          try { fs.renameSync(this.file, this.file + '.1'); } catch (e) {}
        }
      }
      fs.appendFileSync(this.file, JSON.stringify(line) + '\n');
    } catch (e) { /* ignore */ }
    for (const fn of this.listeners) { try { fn(line); } catch (e) {} }
    return line;
  }
  info(scope, msg, extra) { return this._write('info', scope, msg, extra); }
  warn(scope, msg, extra) { return this._write('warn', scope, msg, extra); }
  error(scope, msg, extra) { return this._write('error', scope, msg, extra); }
  ok(scope, msg, extra) { return this._write('ok', scope, msg, extra); }
  onLine(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  tail(n = 200) { return this.ring.slice(-n); }
}

module.exports = { Logger };
