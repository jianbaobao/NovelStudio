'use strict';
const { EventEmitter } = require('events');
const { WebContentsView } = require('electron');
const { newId } = require('../util/core.js');

class BrowserManager extends EventEmitter {
  constructor(opts) {
    super();
    this.win = opts.window;
    this.settings = opts.settings;
    this.logger = opts.logger;
    this.tabs = new Map();
    this.activeId = null;
    this.bounds = { x: 0, y: 0, width: 0, height: 0 };
    this.visible = true;
  }

  _emitState() {
    this.emit('state', this.state());
  }

  state() {
    return {
      activeId: this.activeId,
      visible: this.visible,
      tabs: Array.from(this.tabs.values()).map(t => ({
        id: t.id, title: t.title, url: t.url, site: t.site, loading: t.loading,
      })),
    };
  }

  create(opts) {
    opts = opts || {};
    const id = newId('tab');
    const partition = opts.partition || ('persist:' + (opts.site || 'browse'));
    const view = new WebContentsView({
      webPreferences: {
        partition: partition,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    const wc = view.webContents;
    view.setBackgroundColor('#ffffff');
    const tab = { id: id, view: view, site: opts.site || 'browse', partition: partition, title: opts.title || '新标签页', url: opts.url || 'about:blank', loading: false, cdp: null };
    this.tabs.set(id, tab);
    this.win.contentView.addChildView(view);
    this.setTabVisible(id, false);

    wc.on('page-title-updated', (e, t) => { tab.title = t; this._emitState(); });
    wc.on('did-start-loading', () => { tab.loading = true; this._emitState(); });
    wc.on('did-stop-loading', () => { tab.loading = false; tab.url = wc.getURL(); this._emitState(); });
    wc.on('did-navigate', (e, url) => { tab.url = url; this._emitState(); });
    wc.on('did-navigate-in-page', (e, url) => { tab.url = url; this._emitState(); });
    wc.on('did-fail-load', (e, code, desc, url) => {
      if (code === -3) return;
      this.logger && this.logger.warn('browser', '加载失败 ' + url + ' ' + desc);
      this.emit('load-error', { id: id, code: code, desc: desc, url: url });
    });
    // 注意：后台的「章节管理/新建章节」常用 target=_blank 打开。
    // 早期实现是新开标签页 → 当前页永不跳转，自动化就会一直以为"没进去"。
    // 这里统一改成：拒绝新窗口，直接在当前标签页导航。
    wc.setWindowOpenHandler(({ url }) => {
      if (url && url !== 'about:blank') {
        try { wc.loadURL(url).catch(function () {}); } catch (e) {}
      }
      return { action: 'deny' };
    });

    if (opts.url) wc.loadURL(opts.url).catch(() => {});
    this.activate(id);
    return tab;
  }

  setTabVisible(id, visible) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    tab.view.setVisible(visible);
    if (visible) tab.view.setBounds(this.bounds);
  }

  activate(id) {
    if (!this.tabs.has(id)) return null;
    for (const [tid] of this.tabs) this.setTabVisible(tid, tid === id && this.visible);
    this.activeId = id;
    this._emitState();
    return this.tabs.get(id);
  }

  close(id) {
    const tab = this.tabs.get(id);
    if (!tab) return;
    try { tab.view.webContents.close(); } catch (e) {}
    try { this.win.contentView.removeChildView(tab.view); } catch (e) {}
    this.tabs.delete(id);
    if (this.activeId === id) {
      const next = this.tabs.keys().next();
      this.activeId = next.done ? null : next.value;
      if (this.activeId) this.setTabVisible(this.activeId, this.visible);
    }
    this._emitState();
  }

  active() { return this.activeId ? this.tabs.get(this.activeId) : null; }

  setBounds(rect) {
    rect = rect || {};
    let x = Math.max(0, Math.round(Number(rect.x) || 0));
    let y = Math.max(0, Math.round(Number(rect.y) || 0));
    let width = Math.max(0, Math.round(Number(rect.width) || 0));
    let height = Math.max(0, Math.round(Number(rect.height) || 0));
    // 夹进窗口内容区：越界的 view 会在窗口外留一块黑边，鼠标也点不到。
    // 渲染进程量的是它自己的 CSS px，Electron 的 bounds 用 DIP，缩放 100% 时两者一致。
    try {
      const size = this.win.getContentSize();
      if (size && size[0] > 0 && size[1] > 0) {
        x = Math.min(x, size[0]);
        y = Math.min(y, size[1]);
        width = Math.max(0, Math.min(width, size[0] - x));
        height = Math.max(0, Math.min(height, size[1] - y));
      }
    } catch (e) { /* 窗口正在销毁时读不到尺寸，按原值走 */ }
    const next = { x: x, y: y, width: width, height: height };
    // 页面还没完成布局时渲染进程会报 0×0，如果照单全收，视图就被压成 0 像素
    // —— 页面一片空白、坐标点击全落空、连正文都写不进去。这种「塌陷」直接忽略。
    const collapsed = next.width < 80 || next.height < 80;
    const hasGood = this.bounds && this.bounds.width >= 80 && this.bounds.height >= 80;
    if (collapsed && hasGood && this.visible) return false;
    this.bounds = next;
    const tab = this.active();
    if (tab) tab.view.setBounds(this.bounds);
    return true;
  }

  setVisible(v) {
    this.visible = !!v;
    for (const [tid] of this.tabs) this.setTabVisible(tid, tid === this.activeId && this.visible);
    this._emitState();
  }

  navigate(url) {
    const tab = this.active();
    if (tab) tab.view.webContents.loadURL(url).catch(() => {});
  }

  reload() { const t = this.active(); if (t) t.view.webContents.reload(); }
  goBack() { const t = this.active(); if (t && t.view.webContents.navigationHistory.canGoBack()) t.view.webContents.navigationHistory.goBack(); }
  goForward() { const t = this.active(); if (t && t.view.webContents.navigationHistory.canGoForward()) t.view.webContents.navigationHistory.goForward(); }

  setZoom(z) { const t = this.active(); if (t) t.view.webContents.setZoomLevel(z); }
  devtools() { const t = this.active(); if (t) t.view.webContents.openDevTools({ mode: 'detach' }); }

  destroy() {
    for (const id of Array.from(this.tabs.keys())) this.close(id);
  }
}

module.exports = { BrowserManager };
