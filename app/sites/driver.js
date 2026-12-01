'use strict';
const { sleep, truncate } = require('../util/core.js');
const { locate, waitLocate, clickLocated, typeInto, clickButton, waitText, clickByText } = require('../browser/pagectl.js');
const vision = require('../browser/vision.js');
const human = require('../browser/human.js');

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

  /** 填写作品信息（书名 / 简介 / 主角 / 标签），opts.submit=false 时只填不提交 */
  async fillBookMeta(meta, onEvent, opts) {
    opts = opts || {};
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
    if (filled && opts.submit !== false) {
      const kind = opts.submitKind || 'submitBook';
      try {
        await clickButton(this.cdp, kind, this.sel(kind), 4000);
        this.emit({ type: 'meta', text: '已提交作品信息' });
        await sleep(1500);
      } catch (e) {
        this.emit({ type: 'warn', text: '未找到提交按钮：' + e.message });
      }
    }
    return filled;
  }

  /**
   * 自动新建作品：进工作台 → 点「新建作品」→ 填基本信息 → 提交 → 等到作品页
   * 全流程走页面元素定位；入口按钮找不到时，如果当前页已有表单（有些站是内嵌表单）会直接继续。
   */
  /**
   * 检测反爬/安全验证（番茄这类站点带 secsdk、TTGCaptcha 滑块）。
   * 命中时暂停并提示用户手动完成，验证消失后自动继续。
   */
  async waitCaptcha(opts) {
    opts = opts || {};
    const wc = this.cdp.wc;
    const hit = await human.hasChallenge(wc);
    if (!hit.length) return true;
    this.emit({ type: 'need-captcha', text: '检测到安全验证（' + hit[0] + '）：请在内置浏览器里手动完成验证，程序会等待并自动继续…' });
    const start = Date.now();
    const limit = opts.captchaTimeoutMs || 180000;
    while (Date.now() - start < limit) {
      if (opts.isAborted && opts.isAborted()) return false;
      await sleep(1500);
      const left = await human.hasChallenge(wc);
      if (!left.length) {
        this.emit({ type: 'login-ok', text: '验证已通过，继续执行' });
        await sleep(800);
        return true;
      }
    }
    throw new Error('等待安全验证超时（' + Math.round(limit / 1000) + ' 秒），请完成验证后重试');
  }

  async createBook(meta, opts) {
    opts = opts || {};
    const deadline = Date.now() + (opts.totalTimeoutMs || 180000);
    const guard = (stage) => {
      if (Date.now() > deadline) throw new Error('新建作品整体超时（3 分钟），卡在：' + stage);
      if (opts.isAborted && opts.isAborted()) throw new Error('任务已取消');
    };
    const url = this.base() + (this.cfg.workbenchPath || '/');
    this.emit({ type: 'phase', phase: 'book', text: '打开作者后台，准备新建作品…' });
    await this.go(url);
    guard('打开工作台');
    await this.waitCaptcha(opts);

    // 1) 已经有表单（部分站点把新建表单直接放在工作台上）就直接填
    let formOk = await locate(this.cdp, 'bookName', this.sel('bookName')).catch(() => null);

    // 2) 没有表单：先试录制好的入口选择器，再按文案兜底找入口
    if (!formOk || !formOk.ok) {
      // 有些后台的入口是 target=_blank，会弹新窗口导致后续找不到页面，先就地打开
      await this.cdp.eval('(function(){ try { var as = document.querySelectorAll("a[target=_blank]"); for (var i=0;i<as.length;i++) as[i].target="_self"; return as.length; } catch(e){ return 0; } })()').catch(() => 0);
      const bySel = await clickButton(this.cdp, 'newBook', this.sel('newBook'), 3000).catch(() => false);
      let clickedText = '';
      if (!bySel) {
        const defaults = ['创建作品', '新建作品', '创建新作品', '新建小说', '创建书籍', '开始创作', '写新书', '发布新书', '创建新书', '开新书', '创建小说'];
        const custom = Array.isArray(this.cfg.createEntry) ? this.cfg.createEntry : [];
        const patterns = custom.concat(defaults.filter(function (d) { return custom.indexOf(d) < 0; }));
        clickedText = await clickByText(this.cdp, patterns);
      }
      if (bySel || clickedText) {
        this.emit({ type: 'meta', text: '已点击「' + (clickedText || '新建作品入口') + '」' });
        await sleep(1200);
        guard('点击创建入口');
        await this.waitCaptcha(opts);   // 点入口后常弹滑块
      }
    }

    // 3) 等表单出现；若是「先选类型」的向导（小说 / 短故事），点一下「小说」再等
    formOk = await waitLocate(this.cdp, 'bookName', this.sel('bookName'), 9000).catch(() => null);
    if (!formOk || !formOk.ok) {
      const picked = await clickByText(this.cdp, ['^小说$', '^长篇小说$', '^写小说$'], { maxLen: 8 });
      if (picked) {
        this.emit({ type: 'meta', text: '已选择作品类型：' + picked });
        await sleep(1000);
        formOk = await waitLocate(this.cdp, 'bookName', this.sel('bookName'), 12000).catch(() => null);
      }
    }
    guard('等待建书表单');
    if (!formOk || !formOk.ok) {
      // DOM 完全找不到表单：切视觉模式（截图 + 系统 OCR + 坐标点击）
      this.emit({ type: 'warn', text: 'DOM 里找不到建书表单，改用视觉识别（截图 OCR）重试…' });
      const okVision = await this.visionCreateBook(meta, opts).catch((e) => {
        this.emit({ type: 'warn', text: '视觉模式失败：' + e.message });
        return false;
      });
      if (okVision) return true;
      throw new Error('新建作品表单没有出现（已尝试 DOM 选择器 + 视觉 OCR 两种方式）');
    }

    // 4) 自适应填表：番茄这类后台常是「多步向导」，一步只问一两个字段。
    //    每轮都尝试填能看到字段，再点「下一步/创建/提交」，最多 4 轮。
    const NEXT = ['^下一步$', '^继续$', '^创建作品$', '^确认创建$', '^立即创建$', '^创建$', '^提交$', '^确定$', '^完成$', '^去创作$'];
    let filledTotal = 0;
    let lastAction = '';
    for (let round = 1; round <= 4; round++) {
      const before = await this.countMetaFields();
      if (before > 0) {
        const n = await this.fillBookMeta(meta, this.emit, { submit: false });
        filledTotal += n;
        this.emit({ type: 'meta', text: '第 ' + round + ' 步：填写了 ' + n + ' 个字段' });
      }
      // 已经跳进作品页就不用再点
      const path0 = await this.cdp.eval('location.pathname').catch(() => '');
      if (/\/book\//.test(String(path0))) break;

      let ok = await clickButton(this.cdp, 'createSubmit', this.sel('createSubmit'), 2500).catch(() => false);
      if (!ok) ok = await clickButton(this.cdp, 'submitBook', this.sel('submitBook'), 1500).catch(() => false);
      if (!ok) {
        const t = await clickByText(this.cdp, NEXT, { maxLen: 10 });
        ok = !!t;
        lastAction = t || lastAction;
        if (t) this.emit({ type: 'meta', text: '已点击「' + t + '」' });
      }
      await sleep(1600);
      const path1 = await this.cdp.eval('location.pathname').catch(() => '');
      if (/\/book\//.test(String(path1))) break;
      // 这一轮既没字段也没按钮可点，就没法继续了
      const after = await this.countMetaFields();
      if (!ok && after === 0 && before === 0) break;
    }
    if (!filledTotal && !lastAction) throw new Error('创建页上一个可填字段/按钮都没找到，请在设置里录制「书名」或把该页截图发给开发者');
    this.emit({ type: 'meta', text: '已提交新建作品（共填 ' + filledTotal + ' 个字段）' });

    // 5) 等跳到作品页（路由里出现 /book/）或页面上出现书名
    const started = Date.now();
    let landed = false;
    while (Date.now() - started < (opts.timeoutMs || 20000)) {
      if (opts.isAborted && opts.isAborted()) break;
      const path = await this.cdp.eval('location.pathname').catch(() => '');
      if (/\/book\//.test(String(path))) { landed = true; break; }
      await sleep(500);
    }
    if (!landed) {
      const hasTitle = await this.cdp.eval('(function(){ return document.body && document.body.innerText.indexOf(' + JSON.stringify(String(meta.title || '')) + ') >= 0; })()').catch(() => false);
      landed = !!hasTitle;
    }
    if (!landed) this.emit({ type: 'warn', text: '提交后没检测到进入作品页，请看一眼右侧浏览器（可能还有必填项没填，比如分类/授权方式）' });
    this.emit({ type: 'book:created', title: meta.title || '', landed: landed });
    return landed;
  }

  /**
   * 视觉模式建书：截图 → OCR → 按文案点入口 / 点标签旁边的输入框 / 点下一步。
   * 不依赖任何 CSS 选择器，适合 canvas 渲染或类名加密的后台。
   */
  async visionCreateBook(meta, opts) {
    opts = opts || {};
    const wc = this.cdp.wc;
    const started = Date.now();
    if (opts.deadlineLeft === undefined) opts.deadlineLeft = 120000;
    this.emit({ type: 'meta', text: '视觉模式：开始截屏识别（最多 ' + Math.round(opts.deadlineLeft / 1000) + ' 秒）' });
    const entry = await vision.visionClick(wc, ['创建新书', '新建小说', '创建作品', '新建作品', '开始创作', '创建新作品'], { afterMs: 1500 });
    if (Date.now() - started > opts.deadlineLeft) { this.emit({ type: 'warn', text: '视觉模式超时' }); return false; }
    if (!entry) { this.emit({ type: 'warn', text: '视觉模式：屏幕上没找到「创建新书/新建作品」入口' }); return false; }
    this.emit({ type: 'meta', text: '视觉模式：已点击「' + entry.text + '」' });
    await sleep(1500);

    const fields = [
      [['书名', '作品名', '作品名称', '小说名'], meta.title],
      [['简介', '作品简介', '介绍', '文案'], meta.synopsis],
      [['主角', '主人公', '人物'], meta.protagonist && meta.protagonist.name ? (meta.protagonist.name + '｜' + (meta.protagonist.identity || '')) : ''],
      [['标签'], (meta.tags || []).join(',')],
    ];
    let filled = 0;
    for (const f of fields) {
      const value = (f[1] || '').toString();
      if (!value) continue;
      const ok = await vision.visionFill(wc, f[0], value).catch(() => false);
      if (ok) { filled++; this.emit({ type: 'meta', text: '视觉模式：已填 ' + f[0][0] }); }
      await sleep(300);
    }

    for (let i = 0; i < 3; i++) {
      const next = await vision.visionClick(wc, ['^下一步$', '^创建作品$', '^创建新书$', '^确认创建$', '^提交$', '^完成$', '^确定$', '^立即创建$'], { afterMs: 1800 });
      if (!next) break;
      this.emit({ type: 'meta', text: '视觉模式：已点击「' + next.text + '」' });
      const path = await this.cdp.eval('location.pathname').catch(() => '');
      if (/\/book\//.test(String(path))) break;
    }
    const path2 = await this.cdp.eval('location.pathname').catch(() => '');
    const landed = /\/book\//.test(String(path2)) || (await vision.visionHas(wc, [meta.title]).catch(() => false));
    this.emit({ type: 'book:created', title: meta.title || '', landed: !!landed, mode: 'vision', filled: filled });
    return !!landed;
  }

  /** 当前页面上能识别到的作品信息字段数量（用于判断是不是建书表单） */
  async countMetaFields() {
    let n = 0;
    const kinds = ['bookName', 'synopsis', 'protagonist', 'tags'];
    for (const k of kinds) {
      const info = await locate(this.cdp, k, this.sel(k)).catch(() => null);
      if (info && info.ok) n++;
    }
    return n;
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
