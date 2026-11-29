'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DEFAULT_REPO = 'jianbaobao/NovelStudio';

/** "v1.2.3" / "1.2.3-beta.1" → [1,2,3] */
function versionParts(v) {
  const s = String(v || '').trim().replace(/^v/i, '');
  const main = s.split('-')[0].split('+')[0];
  return main.split('.').map(function (x) { return parseInt(x, 10) || 0; });
}

/** a>b 返回 1，a<b 返回 -1，相等 0（缺位按 0 补） */
function compareVersions(a, b) {
  const pa = versionParts(a);
  const pb = versionParts(b);
  const n = Math.max(pa.length, pb.length);
  for (let i = 0; i < n; i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

function isNewer(latest, current) { return compareVersions(latest, current) > 0; }

/** 从 release 资源里挑安装包：优先安装版，其次便携版 */
function pickAsset(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const exe = list.filter(function (a) { return /\.exe$/i.test(a.name || ''); });
  const setup = exe.find(function (a) { return /setup|installer/i.test(a.name); });
  const portable = exe.find(function (a) { return /portable/i.test(a.name); });
  return setup || portable || exe[0] || null;
}

class Updater {
  constructor(opts) {
    opts = opts || {};
    this.current = String(opts.current || '0.0.0');
    this.repo = opts.repo || DEFAULT_REPO;
    this.cacheMs = opts.cacheMs || 10 * 60 * 1000;
    this.timeoutMs = opts.timeoutMs || 20000;
    this._cache = null;
    this._downloading = false;
  }

  async check(force) {
    if (!force && this._cache && Date.now() - this._cache.at < this.cacheMs) return this._cache.data;
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, this.timeoutMs);
    let res;
    try {
      res = await fetch('https://api.github.com/repos/' + this.repo + '/releases/latest', {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'moyin-updater' },
        signal: ctrl.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      throw new Error('连不上更新服务器：' + ((e && e.message) || e));
    }
    clearTimeout(timer);
    if (res.status === 404) throw new Error('还没有发布过版本');
    if (!res.ok) throw new Error('更新服务器返回 HTTP ' + res.status);
    const json = await res.json();
    const latest = String(json.tag_name || '').replace(/^v/i, '');
    const assets = (json.assets || []).map(function (a) {
      return { name: a.name, size: a.size, url: a.browser_download_url, type: a.content_type };
    });
    const setup = pickAsset(assets);
    const data = {
      current: this.current,
      latest: latest,
      hasUpdate: isNewer(latest, this.current),
      page: json.html_url,
      notes: json.body || '',
      publishedAt: json.published_at,
      assets: assets,
      setup: setup,
      repo: this.repo,
    };
    this._cache = { at: Date.now(), data: data };
    return data;
  }

  /** 下载安装包到临时目录，边下边回报进度 */
  async download(onProgress) {
    if (this._downloading) throw new Error('正在下载中，请稍候');
    const info = await this.check(false);
    if (!info.setup) throw new Error('这个版本没有可用的 Windows 安装包');
    const dir = path.join(os.tmpdir(), 'moyin-update');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, info.setup.name.replace(/[\\/:*?"<>|]/g, '_'));
    this._downloading = true;
    try {
      const res = await fetch(info.setup.url, {
        headers: { 'User-Agent': 'moyin-updater', Accept: 'application/octet-stream' },
        redirect: 'follow',
      });
      if (!res.ok) throw new Error('下载失败：HTTP ' + res.status);
      const total = Number(res.headers.get('content-length')) || info.setup.size || 0;
      const ws = fs.createWriteStream(file);
      let got = 0;
      let lastAt = 0;
      const report = function (final) {
        if (!onProgress) return;
        onProgress({ got: got, total: total, pct: total ? Math.min(100, Math.round((got / total) * 1000) / 10) : 0, done: !!final });
      };
      for await (const chunk of res.body) {
        ws.write(chunk);
        got += chunk.length;
        if (Date.now() - lastAt > 220) { lastAt = Date.now(); report(false); }
      }
      await new Promise(function (resolve, reject) {
        ws.end(function () { resolve(); });
        ws.on('error', reject);
      });
      report(true);
      if (got < 1024) throw new Error('下载内容为空');
      return { file: file, size: got, total: total };
    } finally {
      this._downloading = false;
    }
  }

  /** 静默安装（NSIS /S）并退出，安装完成后可自动重开 */
  runInstaller(file, opts) {
    if (!file || !fs.existsSync(file)) throw new Error('安装包不存在：' + file);
    const args = ['/S'];
    if (opts && opts.relaunch) args.push('--relaunch');
    const child = spawn(file, args, { detached: true, stdio: 'ignore', windowsHide: false });
    child.unref();
    return true;
  }

  installDirHint() {
    return path.join(os.tmpdir(), 'moyin-update');
  }
}

module.exports = { Updater: Updater, compareVersions: compareVersions, isNewer: isNewer, pickAsset: pickAsset, versionParts: versionParts };
