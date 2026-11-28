'use strict';
const { sleep, truncate } = require('../util/core.js');
const { locate, waitLocate, clickLocated, typeInto, clickButton, waitText } = require('../browser/pagectl.js');

class SiteDriver {
  constructor(opts) {
    this.cdp = opts.cdp;
    this.site = opts.site;
    this.cfg = opts.cfg || {};
    this.settings = opts.settings;
    this.logger = opts.logger;
    this.emit = opts.emit || function () {};
  }

  sel(kind) {
    const map = this.cfg.selectors || {};
    const s = map[kind] || (kind === 'content' ? (map.chapterContent || '') : '');
    return s || '';
  }
  base() { return (this.cfg.baseUrl || '').replace(/\/+$/, ''); }

  async go(url) {
    await this.cdp.wc.loadURL(url);
    await this.cdp.waitReady(30000);
    await sleep(400);
  }

  async isLoginPage() {
    return this.cdp.eval('(function(){ var t=(document.body?document.body.innerText:"").toLowerCase(); var hasPwd=!!document.querySelector("input[type=password]"); return hasPwd && (/登录|登陆|login/.test(t) || document.querySelectorAll("input").length<=3); })()');
  }

  async waitForWorkbench(timeoutMs, isAborted) {
    const start = Date.now();
    while (Date.now() - start < (timeoutMs || 600000)) {
      if (isAborted && isAborted()) return false;
      const login = await this.isLoginPage().catch(() => true);
      if (!login) return true;
      await sleep(1000);
    }
    return false;
  }

  /** 打开工作台；若需要登录则等待用户在浏览器里手动完成 */
  async openWorkbench(opts) {
    opts = opts || {};
    const url = this.base() + (this.cfg.workbenchPath || '/');
    this.emit({ type: 'nav', text: '打开工作台 ' + url });
    await this.go(url);
    if (await this.isLoginPage()) {
      this.emit({ type: 'need-login', text: '检测到登录页：请在右侧浏览器中完成登录，程序会自动继续（最长等待 10 分钟）' });
      const ok = await this.waitForWorkbench(opts.loginTimeoutMs || 600000, opts.isAborted);
      if (!ok) throw new Error('等待登录超时，请先在浏览器中登录作者后台');
      this.emit({ type: 'login-ok', text: '已检测到登录状态，继续执行' });
      if (this.cfg.workbenchPath) { await this.go(url); }
    }
    return true;
  }

  /** 填写作品信息（书名 / 简介 / 主角 / 标签） */
  async fillBookMeta(meta, onEvent) {
    const fields = [
      ['bookName', meta.title],
      ['synopsis', meta.synopsis],
      ['protagonist', meta.protagonist && meta.protagonist.name ? (meta.protagonist.name + '｜' + (meta.protagonist.identity || '')) : ''],
      ['tags', (meta.tags || []).join(',')],
    ];
    let filled = 0;
    for (const f of fields) {
      const value = (f[1] || '').toString();
      if (!value) continue;
      try {
        const info = await locate(this.cdp, f[0], this.sel(f[0]));
        if (!info || !info.ok) { this.emit({ type: 'warn', text: '未找到字段 ' + f[0] + '，跳过' }); continue; }
        await typeInto(this.cdp, f[0], this.sel(f[0]), value, { fast: true, clear: true, focusDelayMs: 180 });
        filled++;
        this.emit({ type: 'meta', field: f[0], text: '已填写 ' + f[0] + '：' + truncate(value, 24) });
        await sleep(220);
      } catch (e) {
        this.emit({ type: 'warn', text: '填写 ' + f[0] + ' 失败：' + e.message });
      }
    }
    if (filled) {
      try {
        await clickButton(this.cdp, 'submitBook', this.sel('submitBook'), 4000);
        this.emit({ type: 'meta', text: '已提交作品信息' });
        await sleep(1500);
      } catch (e) {
        this.emit({ type: 'warn', text: '未找到提交按钮：' + e.message });
      }
    }
    return filled;
  }

  async hasEditor() {
    const info = await locate(this.cdp, 'content', this.sel('content')).catch(() => null);
    return !!(info && info.ok);
  }

  /** 确保处于章节编辑页 */
  async ensureChapterEditor(index) {
    if (await this.hasEditor()) return true;
    const doc = await clickButton(this.cdp, 'newChapterBtn', this.sel('newChapterBtn'), 8000).catch(() => null);
    if (!doc) throw new Error('未找到「新建章节」入口');
    this.emit({ type: 'nav', text: '已进入第' + index + '章编辑页' });
    await sleep(800);
    return this.hasEditor();
  }

  async fillChapterTitle(title) {
    if (!title) return;
    try {
      await typeInto(this.cdp, 'chapterTitle', this.sel('chapterTitle'), title, { fast: true, clear: true, focusDelayMs: 160 });
    } catch (e) {
      this.emit({ type: 'warn', text: '章节名填写失败：' + e.message });
    }
  }

  /** 逐字“写”入正文 */
  async typeContent(content, opts, hooks) {
    const typing = this.settings.get('typing');
    return typeInto(this.cdp, 'content', this.sel('content'), content, Object.assign({
      baseDelayMs: typing.baseDelayMs, jitterMs: typing.jitterMs,
      punctuationPauseMs: typing.punctuationPauseMs, paragraphPauseMs: typing.paragraphPauseMs,
      mistakeRate: typing.mistakeRate, burstEvery: typing.burstEvery, burstPauseMs: typing.burstPauseMs,
      speed: typing.speed || 1, focusDelayMs: typing.firstFocusDelayMs,
    }, opts || {}), hooks || {});
  }

  async currentWords() {
    return this.cdp.eval('(function(){ var el=document.querySelector("[data-ns-target=content]"); var t=el?(el.innerText||el.value||""):""; return t.replace(/\\s/g,"").length; })()');
  }

  /** 点击发布并等待成功信号 */
  async publish(opts) {
    opts = opts || {};
    const before = await this.currentWords();
    const urlBefore = this.cdp.wc.getURL();
    let clicked = false;
    try {
      await clickButton(this.cdp, 'publishBtn', this.sel('publishBtn'), 6000);
      clicked = true;
    } catch (e) {
      if (opts.allowDraft) {
        await clickButton(this.cdp, 'saveBtn', this.sel('saveBtn'), 4000);
        return { ok: true, mode: 'draft' };
      }
      throw new Error('未找到发布按钮');
    }
    const start = Date.now();
    while (Date.now() - start < (opts.timeout || 30000)) {
      await sleep(700);
      const after = await this.currentWords().catch(() => before);
      const text = await this.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(() => '');
      const urlNow = this.cdp.wc.getURL();
      if (/发布成功|提交成功|已提交|保存成功|审核中/.test(text)) return { ok: true, mode: 'toast' };
      if (urlNow !== urlBefore) return { ok: true, mode: 'nav' };
      if (before > 50 && after < Math.max(5, before * 0.2)) return { ok: true, mode: 'cleared' };
    }
    return { ok: false, clicked: clicked, reason: '未检测到发布成功的页面反馈' };
  }

  async takeScreenshot(dir, name) {
    try {
      const buf = await this.cdp.screenshot();
      const fs = require('fs');
      const path = require('path');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name + '.png');
      fs.writeFileSync(file, buf);
      return file;
    } catch (e) { return null; }
  }
}

module.exports = { SiteDriver };
