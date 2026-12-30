'use strict';
const { sleep, truncate, sanitizeChapterTitle } = require('../util/core.js');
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
    // 真实站点上 loadURL 常被上一次导航打断（ERR_ABORTED -3），这里重试几次再放弃
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await this.cdp.wc.loadURL(url);
        lastErr = null;
        break;
      } catch (e) {
        lastErr = e;
        const aborted = /-3|ERR_ABORTED|aborted|Object has been destroyed/i.test(String(e && e.message || ''));
        this.emit({ type: 'warn', text: '打开页面失败（第 ' + attempt + ' 次）：' + String(e && e.message || e).slice(0, 60) });
        if (!aborted && attempt >= 2) break;
        await sleep(800 * attempt);
      }
    }
    if (lastErr) throw lastErr;
    await this.cdp.waitReady(30000);
    await sleep(400);
    // 番茄的「章节管理」等入口常用 target=_blank / window.open 新开窗口，
    // 这里统一改成同页跳转，否则点击后当前页面永远"未跳转"。
    await this.cdp.eval('(function(){' +
      'try{' +
      '  window.open = function(u){ if(u) location.href = u; return null; };' +
      '  var as=document.querySelectorAll("a[target=_blank]");' +
      '  for(var i=0;i<as.length;i++) as[i].target="_self";' +
      '}catch(e){} return 1;})()').catch(function () { return 0; });
  }

  async isLoginPage() {
    return this.cdp.eval('(function(){ var t=(document.body?document.body.innerText:"").toLowerCase(); var hasPwd=!!document.querySelector("input[type=password]"); return hasPwd && (/登录|登陆|login/.test(t) || document.querySelectorAll("input").length<=3); })()');
  }

  async waitForWorkbench(timeoutMs, isAborted) {
    const start = Date.now();
    while (Date.now() - start < (timeoutMs || 600000)) {
      if (isAborted && isAborted()) return false;
      // 读不到页面（CDP 抖动）时不要当成「需要登录」，否则会白等；只有明确是登录页才继续等
      const probe = await this.isLoginPage().then(function (v) { return { ok: true, login: v }; }).catch(function () { return { ok: false }; });
      if (probe.ok && !probe.login) return true;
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
      const waitMs = opts.loginTimeoutMs || 180000;
      this.emit({
        type: 'need-login',
        text: '检测到登录页：请在右侧浏览器里扫码/密码登录，程序会自动继续（最长等待 ' + Math.round(waitMs / 60000) + ' 分钟）',
      });
      // 静默等待会被当成「卡住」：每 15 秒报一次进度
      const waitTimer = setInterval(() => {
        this.emit({ type: 'meta', text: '仍在等待登录…（登录成功后会自动继续）' });
      }, 15000);
      const ok = await this.waitForWorkbench(waitMs, opts.isAborted).finally(function () { clearInterval(waitTimer); });
      if (!ok) throw new Error('等待登录超时（' + Math.round(waitMs / 60000) + ' 分钟），请先在右侧浏览器登录作者后台，再点开始');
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
    // 书名必须是「书名」，不能把题材（方向）当书名填进去
    const title = String(meta.title || '').trim();
    const dir = String(meta.direction || '').trim();
    if (!title) throw new Error('作品还没有书名，请先点「生成设定与大纲」，再新建作品');
    if (dir && (title === dir || dir.indexOf(title) >= 0 || title.indexOf(dir) >= 0)) {
      throw new Error('书名被题材占位了（当前「' + title + '」）。请先点「生成设定与大纲」拿到正式书名，再新建作品');
    }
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

    // 4) 逐项填 + 读回校验 + 失败重试（状态机）
    const ff = require('./formfill.js');
    const gender = this.guessGender(meta);
    const cleanTitle = String(meta.title || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9，：！？【】]/g, '').slice(0, 15);
    const tagValues = [meta.genre, meta.subGenre].concat(meta.tags || []).filter(Boolean).map(String);
    const tasks = [
      { key: 'title', labels: ['书本名称', '作品名称', '书名', '小说名'], kind: 'type', value: cleanTitle, sel: 'bookName' },
      { key: 'gender', labels: ['目标读者', '读者性别'], kind: 'radio', value: gender },
      { key: 'tag', labels: ['阅读标签', '作品标签', '分类'], kind: 'select', value: tagValues },
      { key: 'chips', labels: ['内容标签'], kind: 'chips', value: tagValues },
      { key: 'hero', labels: ['主角名', '主角'], kind: 'type', value: (meta.protagonist && meta.protagonist.name) || '', sel: 'protagonist' },
      { key: 'desc', labels: ['作品简介', '简介', '作品介绍'], kind: 'type', value: String(meta.synopsis || '').slice(0, 500), sel: 'synopsis' },
    ];
    const done = {};
    const report = [];
    for (let round = 0; round < 3; round++) {
      let acted = 0;
      for (const t of tasks) {
        if (done[t.key]) continue;
        if (!t.value || (Array.isArray(t.value) && !t.value.length)) { done[t.key] = true; continue; }
        let r = { ok: false, why: '' };
        if (t.kind === 'type') r = await ff.typeField(this, t.labels, t.value, this.sel(t.sel || ''));
        else if (t.kind === 'radio') r = await ff.chooseRadio(this, t.labels, t.value);
        else if (t.kind === 'select') r = await ff.chooseSelect(this, t.labels, t.value, this.sel('tags'));
        else if (t.kind === 'chips') {
          // 内容标签：点开弹层多选 chips（番茄是必填，但别的站点可能没有，没有就跳过）
          const hasChips = await this.cdp.eval('(function(label){' +
            'var ns=document.querySelectorAll("label,div,span");' +
            'for(var i=0;i<ns.length;i++){var el=ns[i];if(el.children.length>1)continue;' +
            'if((el.textContent||"").trim()===label){var r=el.getBoundingClientRect();if(r.width>4)return true;}}' +
            'return false;})(' + JSON.stringify('内容标签') + ')').catch(function () { return false; });
          if (!hasChips) { done[t.key] = true; continue; }
          const cr = await this.pickChips('内容标签', t.value, 4).catch(function (e) { return { ok: false, picked: [], reason: e.message }; });
          r = { ok: !!cr.ok, why: cr.ok ? ('已选 ' + cr.picked.join('、')) : (cr.reason || '未选上') };
        }
        if (r.why === ('没找到字段 ' + t.labels[0]) || r.why === '没找到字段' || r.why === '没找到下拉') { continue; }
        acted++;
        if (r.ok) { done[t.key] = true; report.push(t.labels[0] + ':' + r.why); }
        this.emit({ type: 'meta', text: '填「' + t.labels[0] + '」→ ' + (r.ok ? 'OK' : '重试') + '（' + r.why + '）' });
        await sleep(300);
      }
      if (Object.keys(done).length >= tasks.length || !acted) break;
      await sleep(500);
    }
    const okCount = Object.keys(done).length;
    this.emit({ type: 'meta', text: '填表结果：' + (report.join('，') || '无字段填入') });
    if (okCount < 2) throw new Error('建书表单只填成功 ' + okCount + ' 项，请检查页面');
    const filledTotal = okCount;
    // 封面（番茄必填链路的一环；配置了才上传）
    if (opts.cover) {
      const cv = await this.uploadCover(opts.cover).catch(function (e) { return { ok: false, why: e.message }; });
      this.emit({ type: cv.ok ? 'meta' : 'warn', text: '封面上传：' + (cv.ok ? '成功' : cv.why) });
    }

    // 试运行：把所有字段实际值读回来导出，不点提交（用于确认选择对不对）
    if (opts.dryRun) {
      const snapshot = await this.cdp.eval('(function(){' +
        'var out={fields:[],selects:[],text:(document.body?document.body.innerText:"").replace(/\\s+/g," ").slice(0,600)};' +
        'var fs=document.querySelectorAll("input,textarea");' +
        'for(var i=0;i<fs.length;i++){var el=fs[i];var r=el.getBoundingClientRect();if(r.width<6)continue;' +
        'out.fields.push({ph:el.getAttribute("placeholder")||"",value:String(el.value||""),err:/error/.test(el.className||"")});}' +
        'var ss=document.querySelectorAll("[class*=select-view]");' +
        'for(var j=0;j<ss.length;j++){out.selects.push((ss[j].textContent||"").trim().slice(0,20));}' +
        'return out;' +
        '})()').catch(function () { return null; });
      if (snapshot) {
        const lines = snapshot.fields.map(function (f) { return (f.ph || '字段') + '=' + (f.value || '（空）') + (f.err ? ' [报错]' : ''); });
        const sel = snapshot.selects.length ? ('下拉：' + snapshot.selects.join(' / ')) : '下拉：无';
        this.emit({ type: 'meta', text: '【试运行】' + lines.join('；') + '；' + sel });
        const empty = snapshot.fields.filter(function (f) { return !String(f.value || '').trim(); }).length;
        const bad = snapshot.fields.filter(function (f) { return f.err; }).length;
        this.emit({ type: 'meta', text: '【试运行】共 ' + snapshot.fields.length + ' 个输入框，空 ' + empty + ' 个，报错 ' + bad + ' 个；未提交' });
      }
      const shot = await this.captureTo(this.cdp.wc).catch(function () { return ''; });
      this.emit({ type: 'book:created', title: meta.title || '', landed: false, mode: 'dry-run', shot: shot });
      return false;
    }

    // 5) 只提交一次：页面重置不再自动重填，避免看起来「一直重新开始」
    guard('提交建书表单');
    let submitted = false;
    const btnKinds = ['createSubmit', 'submitBook'];
    for (const kind of btnKinds) {
      if (await clickButton(this.cdp, kind, this.sel(kind), 2500).catch(() => false)) { submitted = true; break; }
    }
    if (!submitted) {
      const t = await clickByText(this.cdp, ['^下一步$', '^创建作品$', '^创建新书$', '^确认创建$', '^立即创建$', '^提交$', '^完成$'], { maxLen: 10 });
      submitted = !!t;
      if (t) this.emit({ type: 'meta', text: '已点击「' + t + '」' });
    }
    if (!submitted) throw new Error('没找到「创建作品」按钮，请在设置里录制它');
    this.emit({ type: 'meta', text: '已提交建书表单（共填 ' + filledTotal + ' 个字段）' });
    await sleep(2500);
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

  /**
   * 点开「某个标签」所在行的下拉框，并选中包含给定关键词的选项。
   * 番茄的「阅读标签 / 内容标签」是 arco-select（div 不是 input），必须走点选。
   */
  async selectByLabel(labelText, values, opts) {
    opts = opts || {};
    const open = await this.cdp.eval('(function(label){' +
      'var all=document.querySelectorAll("label,div,span");var anchor=null;' +
      'for(var i=0;i<all.length;i++){var el=all[i];if(el.children.length>1)continue;var t=(el.textContent||"").trim();if(t===label){anchor=el;break;}}' +
      'if(!anchor)return "no-label";' +
      'var row=anchor.closest("[class*=form-item],[class*=item],tr")||anchor.parentElement;' +
      'var trigger=row.querySelector("[class*=select],[class*=Select]");' +
      'if(!trigger)return "no-select";' +
      'trigger.click();return "opened";' +
      '})(' + JSON.stringify(labelText) + ')').catch(function () { return 'error'; });
    if (open !== 'opened') return { ok: false, reason: open };
    await sleep(700);
    const picked = await this.cdp.eval('(function(vals){' +
      'var opts=document.querySelectorAll("[class*=select-option],[class*=Select-option],[role=option],li[class*=option]");' +
      'var list=[];for(var i=0;i<opts.length;i++){var t=(opts[i].textContent||"").trim();if(t)list.push(t);}' +
      'for(var k=0;k<vals.length;k++){for(var j=0;j<opts.length;j++){var tx=(opts[j].textContent||"").trim();if(tx.indexOf(vals[k])>=0){opts[j].click();return tx;}}}' +
      'if(opts.length&&vals.length===0){opts[0].click();return (opts[0].textContent||"").trim();}' +
      'return "";' +
      '})(' + JSON.stringify(values || []) + ')').catch(function () { return ''; });
    await sleep(500);
    return { ok: !!picked, picked: picked };
  }

  /**
   * 按顺序操作页面上的下拉框（arco-design 的 select）。
   * 番茄建书页正好两个：0=阅读标签，1=内容标签。
   */
  async selectByIndex(index, values) {
    const openRes = await this.cdp.eval('(function(idx){' +
      'var sels=document.querySelectorAll("[class*=select-view],[class*=select-trigger]");' +
      'if(!sels.length) return "no-select";' +
      'if(idx>=sels.length) return "idx-out";' +
      'var el=sels[idx];' +
      'var r=el.getBoundingClientRect(); if(r.width<20) return "hidden";' +
      'el.scrollIntoView({block:"center"}); el.click();' +
      'return "opened";' +
      '})(' + Number(index) + ')').catch(function () { return 'error'; });
    if (openRes !== 'opened') return { ok: false, reason: openRes };
    await sleep(800);
    const picked = await this.cdp.eval('(function(vals){' +
      'var opts=document.querySelectorAll("[class*=select-option],[role=option]");' +
      'if(!opts.length) return "";' +
      'function text(el){ return (el.textContent||"").trim(); }' +
      'for(var k=0;k<vals.length;k++){ for(var j=0;j<opts.length;j++){ if(text(opts[j]).indexOf(vals[k])>=0){ opts[j].click(); return text(opts[j]); } } }' +
      'for(var m=0;m<opts.length;m++){ if(!opts[m].getAttribute("disabled")){ opts[m].click(); return text(opts[m]); } }' +
      'return "";' +
      '})(' + JSON.stringify(values || []) + ')').catch(function () { return ''; });
    await sleep(600);
    return { ok: !!picked, picked: picked || '', reason: picked ? '' : '选项未命中' };
  }

  /** 截当前页面存文件，返回路径（试运行/排错留证据用） */
  async captureTo(wc) {
    try {
      const fs = require('fs');
      const os = require('os');
      const path = require('path');
      const img = await wc.capturePage();
      const f = path.join(os.tmpdir(), 'ns-create-' + Date.now() + '.png');
      fs.writeFileSync(f, img.toPNG());
      return f;
    } catch (e) { return ''; }
  }

  /**
   * 进入「已存在的那个作品」的章节管理页。
   * 番茄的章节编辑器在具体作品下，必须先按书名点进去，否则「新建章节」永远找不到。
   */
  /**
   * 把页面切成桌面视口（1280×900）。
   * 内置浏览器面板只有 700 多像素宽，番茄的发布弹层会撑到视口外（坐标点击直接落空，
   * 表现就是「未检测到发布成功的页面反馈」）。模拟一个桌面视口后所有按钮都落在可视范围内。
   */
  async useDesktopViewport() {
    if (this._desktopViewport) return true;
    // 面板本来就够宽就不用模拟了，免得页面被缩放得又小又糊
    const vw = Number(await this.cdp.eval('(function(){return window.innerWidth||0})()').catch(function () { return 0; }) || 0);
    if (vw >= 1000) { this._desktopViewport = true; return true; }
    try {
      await this.cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280, height: 900, deviceScaleFactor: 1, mobile: false,
      });
      this._desktopViewport = true;
      this.emit({ type: 'meta', text: '已切到 1280×900 桌面视口（按钮不再跑到视口外）' });
      return true;
    } catch (e) {
      this.emit({ type: 'warn', text: '切桌面视口失败：' + e.message });
      return false;
    }
  }

  /** 手动作业结束：把模拟出来的桌面视口撤掉，页面恢复成按面板大小正常显示 */
  async releaseViewport() {
    if (!this._desktopViewport) return false;
    this._desktopViewport = false;
    try {
      await this.cdp.send('Emulation.clearDeviceMetricsOverride', {});
      return true;
    } catch (e) { return false; }
  }

  /** 记住这本书「章节管理」的地址：后续每章直接跳回去，不再重走「作品列表 → 点卡片 → 读链接」 */
  rememberBookNav(url, title) {
    const href = String(url || '').split('#')[0];
    if (!href || !/chapter-manage/i.test(href)) return;
    const bookId = (href.match(/chapter-manage\/([0-9A-Za-z]+)/) || [])[1] || '';
    const same = this.bookNav && this.bookNav.url === href;
    this.bookNav = { url: href, bookId: bookId, title: String(title || this.bookNav && this.bookNav.title || '') };
    if (!same) this.emit({ type: 'meta', text: '已记住章节管理地址，后续章节直接在这里新建' });
  }

  /**
   * 现在是不是就在「章节管理」页。
   * 判定两件事：URL 上是 chapter-manage，且页面上真有章节表格/Chip（防止跳转还没完成就误判）。
   */
  async onChapterManage() {
    const href = String(await this.cdp.eval('location.href').catch(function () { return ''; }));
    if (!/chapter-manage/.test(href)) return false;
    const ok = await this.cdp.eval('(function(){' +
      'var t=document.body?document.body.innerText:"";' +
      'return /章节名称/.test(t) || /新建章节/.test(t) || /草稿箱/.test(t);})()').catch(function () { return false; });
    return !!ok;
  }

  /** 当前是不是还在本书的章节页/编辑页（在的话就不该重走整套导航） */
  async inBook() {
    const href = String(await this.cdp.eval('location.href').catch(function () { return ''; }));
    return /chapter-manage|\/publish\//.test(href);
  }

  /** 读章节管理表格的每行文字（没有表格返回空数组） */
  async readChapterRows() {
    const rows = await this.cdp.eval('(function(){' +
      'var out=[], trs=document.querySelectorAll("tr");' +
      'for(var i=0;i<trs.length;i++){var t=(trs[i].innerText||"").replace(/\\s+/g," ").trim();' +
      'if(!t) continue; if(t.indexOf("章节名称")>=0) continue; out.push(t);} return out;})()').catch(function () { return []; });
    return Array.isArray(rows) ? rows : [];
  }

  /**
   * 真实后台数据：直接调作者后台的章节列表接口（同一个登录会话里带 cookie），
   * 比读 DOM 表格靠谱得多 —— 页面可能只渲染当前分卷/当前页，还会被缓存。
   * @returns {Promise<{total:number, items:Array<{index:number,title:string,words:number,id:string}>, statusText:Object}>}
   */
  async platformChapters() {
    let bookId = (this.bookNav && this.bookNav.bookId) || (String(this.cdp.wc.getURL()).match(/writer\/([0-9]+)/) || [])[1] || '';
    if (!bookId) {
      // 页面上的链接里常带书号（/main/writer/<bookId>/...）
      bookId = String(await this.cdp.eval('(function(){' +
        'var as=document.querySelectorAll("a[href]");' +
        'for(var i=0;i<as.length;i++){var h=as[i].getAttribute("href")||"";' +
        'var m=h.match(/\/main\/writer\/([0-9]{6,})/); if(m) return m[1];} return "";})()').catch(function () { return ''; }) || '');
    }
    if (!bookId) return null;
    const res = await this.cdp.eval('(async function(bookId){' +
      'var q="aid=2503&app_name=muye_novel&book_id="+bookId;' +
      'var out={total:0,items:[],statusText:{}};' +
      'try{' +
      '  var r=await fetch("https://fanqienovel.com/api/author/chapter/chapter_list/v1?"+q+"&page_index=0&page_count=200&status=2",{credentials:"include",cache:"no-store"});' +
      '  var j=await r.json(); var d=j.data||{}; out.total=d.total_count||0;' +
      '  (d.item_list||[]).forEach(function(x){ out.items.push({id:String(x.item_id||""),index:Number(x.index)||0,title:String(x.title||""),words:Number(x.word_number)||0}); });' +
      '}catch(e){ out.err=String(e&&e.message||e); }' +
      'try{' +
      '  var trs=document.querySelectorAll("tr");' +
      '  for(var i=0;i<trs.length;i++){var t=(trs[i].innerText||"").replace(/\\s+/g," ").trim();' +
      '    var m=t.match(/第\\s*(\\d+)\\s*章/); if(!m) continue;' +
      '    var st=(t.match(/(已发布|审核中|待发布|草稿|审核未通过|已下架)/)||[])[1]||"";' +
      '    if(st) out.statusText[m[1]]=st;' +
      '  }' +
      '}catch(e){}' +
      'return out;})(' + JSON.stringify(bookId) + ')').catch(function () { return null; });
    if (!res) return null;
    // 顺便把平台上的「第N章」标题号对齐到 index（后台的 index 是创建序号，不等于章节号）
    for (const it of res.items) {
      const m = String(it.title || '').match(/第\s*(\d+)\s*章/);
      it.chapterNo = m ? Number(m[1]) : 0;
    }
    return res;
  }

  /** 平台上的章节进度：最新章节序号、已发布最高序号、待发布数量 */
  async platformProgress() {
    if (!(await this.onChapterManage())) {
      const ok = await this.backToChapterManage().catch(function () { return false; });
      if (!ok) return null;
      await sleep(1500);
    }
    const rows = await this.readChapterRows();
    const list = require('./chapterlist.js');
    const sum = list.summarize(rows);
    this.emit({ type: 'meta', text: '平台章节：最新第 ' + sum.maxIndex + ' 章，待发布 ' + sum.pendingCount + ' 章' });
    return sum;
  }

  /** 回到（已记住的）章节管理页：一次跳转搞定 */
  async gotoChapterManage() {
    if (!this.bookNav || !this.bookNav.url) return false;
    const href = String(await this.cdp.eval('location.href').catch(function () { return ''; }));
    if (/chapter-manage/.test(href)) return true;
    this.emit({ type: 'meta', text: '直接回到章节管理页（不再重走作品列表）' });
    try { await this.go(this.bookNav.url); } catch (e) { this.emit({ type: 'warn', text: '回章节页失败：' + e.message }); }
    await sleep(1200);
    const now = String(await this.cdp.eval('location.href').catch(function () { return ''; }));
    return /chapter-manage/.test(now);
  }

  /** 本章结束把页面停回章节管理页，下一章可以直接点「新建章节」 */
  async backToChapterManage() {
    if (!this.bookNav || !this.bookNav.url) return false;
    if (await this.onChapterManage().catch(function () { return false; })) return true;
    return await this.gotoChapterManage();
  }

  async openBook(meta, opts) {
    opts = opts || {};
    const title = String(meta && meta.title || '').trim();
    if (!title) return false;
    const base = this.base();
    // 已经记住这本书的章节管理地址：直接跳回去，跳过「作品列表 → 点卡片 → 读链接」整套
    if (!opts.force && this.bookNav && this.bookNav.url && (!this.bookNav.title || this.bookNav.title === title)) {
      if (await this.gotoChapterManage()) {
        this.emit({ type: 'meta', text: '已在《' + title + '》章节页，跳过重新进入' });
        return true;
      }
    }
    // —— 纯视觉优先：截图 → OCR → 按文字坐标点击，不依赖 DOM/URL ——
    try {
      const ocr = require('./ocrflow.js');
      const wc = this.cdp.wc;
      await this.go(base + (this.cfg.workbenchPath || '/main/writer/'));
      await sleep(1500);
      const entered = await ocr.enterByVision(wc);
      if (entered.ok) {
        this.emit({ type: 'meta', text: '视觉进入：' + entered.by });
        await sleep(1500);
        const ed = await ocr.openEditor(wc);
        if (ed) this.emit({ type: 'meta', text: '视觉点击：' + ed });
        if (await this.hasEditor().catch(() => false)) return true;
        const nb = await locate(this.cdp, 'newChapterBtn', this.sel('newChapterBtn')).catch(() => null);
        if (nb && nb.ok) return true;
      } else {
        this.emit({ type: 'warn', text: '视觉模式没找到「章节管理/作品相关」，改用 DOM 方案' });
      }
    } catch (e) {
      this.emit({ type: 'warn', text: '视觉模式异常：' + e.message });
    }

    const candidates = ['/main/writer/book-manage', this.cfg.workbenchPath || '/'];
    for (const p of candidates) {
      this.emit({ type: 'phase', phase: 'book', text: '打开作品列表，查找《' + title + '》' });
      await this.go(base + p);
      await sleep(1200);
      // 0) 先在作品卡片里点「章节管理 / 作品相关」，比点标题更可靠
      const cardHit = await this.enterBookCard(title).catch(function () { return ''; });
      if (cardHit === 'chapter-manage' || cardHit === 'go-write' || cardHit === 'opened-menu') {
        await sleep(1500);
        const nowHref = String(await this.cdp.eval('location.href').catch(() => ''));
        const moved = !/book-manage|\/main\/writer\/?$/.test(nowHref);
        const hasEd = await this.hasEditor().catch(() => false);
        this.emit({ type: 'meta', text: '点击结果：' + (moved ? '已跳转 ' : '未跳转 ') + nowHref.replace(base, '') });
        if (hasEd) { this.emit({ type: 'meta', text: '已在《' + title + '》的编辑页' }); return true; }
        if (moved) return true;   // 到了作品页/章节页，交给后续找「新建章节」
        this.emit({ type: 'warn', text: '点了卡片按钮但页面没跳转，改用「读作品链接直接跳转」' });
        // 卡片里「章节管理」多半是链接：把它的 href 取出来直接跳
        const link = await this.cdp.eval('(function(t){' +
          'function txt(e){return (e.textContent||"").replace(/\\s+/g," ").trim();}' +
          'var as=document.querySelectorAll("a[href]");' +
          'for(var i=0;i<as.length;i++){var a=as[i];var card=a.closest("[class*=card],[class*=item],[class*=book]")||a.parentElement;' +
          'if(card&&txt(card).indexOf(t)>=0){var h=a.getAttribute("href")||"";if(h&&!/^(javascript|#)/.test(h))return h;}}' +
          'return "";})(' + JSON.stringify(title) + ')').catch(function () { return ''; });
        if (link) {
          const abs2 = /^https?:/.test(link) ? link : (base + (link.startsWith('/') ? link : '/' + link));
          this.emit({ type: 'meta', text: '点不动，直接跳转：' + abs2.replace(base, '') });
          await this.go(abs2);
          await sleep(1500);
        }
      }
      // 0.5) 直接从卡片里揪出作品链接，跳过去（最稳，绕开所有悬停/弹层）
      const href2 = await this.cdp.eval('(function(title){' +
        'var as=document.querySelectorAll("a[href]");' +
        'for(var i=0;i<as.length;i++){var a=as[i];var h=a.getAttribute("href")||"";' +
        'if(!/\/main\/writer\//i.test(h))continue;' +
        'var card=a.closest("[class*=card],[class*=item],[class*=book]")||a.parentElement;' +
        'if(card&&(card.textContent||"").indexOf(title)>=0)return h;}' +
        'return "";})(' + JSON.stringify(title) + ')').catch(function () { return ''; });
      if (href2) {
        const abs = /^https?:/.test(href2) ? href2 : (base + (href2.startsWith('/') ? href2 : '/' + href2));
        this.emit({ type: 'meta', text: '按作品链接跳转：' + abs.replace(base, '') });
        await this.go(abs);
        await sleep(1500);
        const hasEd2 = await this.hasEditor().catch(() => false);
        if (hasEd2) { this.emit({ type: 'meta', text: '已进入《' + title + '》编辑页' }); return true; }
        const go2 = await clickByText(this.cdp, ['章节管理', '新建章节', '写新章节', '继续创作'], { maxLen: 8 }).catch(function () { return ''; });
        if (go2) { this.emit({ type: 'meta', text: '作品页内点击「' + go2 + '」' }); await sleep(1600); }
        if (await this.hasEditor().catch(() => false)) return true;
      }
      // 0.9) 直接点列表里这本书的「章节管理 / 进入作品」链接（最省事，别先按标题点）
      const direct = await clickByText(this.cdp, ['章节管理', '进入作品', '去写作', '管理作品', '查看作品'], { maxLen: 8 }).catch(function () { return ''; });
      if (direct) {
        this.emit({ type: 'meta', text: '已点击「' + direct + '」' });
        await sleep(2200);
        const u3 = String(await this.cdp.eval('location.href').catch(() => ''));
        this.emit({ type: 'meta', text: '当前页面：' + u3.replace(base, '') });
        // 关键：chapter-manage 就是这本书的章节页，这里已经有「新建章节」，
        // 不能再往下走（以前会继续点书名，反而跳回 book-manage 把好页面丢掉）
        if (/chapter-manage/.test(u3) || /\/book\//.test(u3) || await this.hasEditor().catch(() => false)) {
          this.emit({ type: 'meta', text: '已进入《' + title + '》章节页' });
          this.rememberBookNav(u3, title);
          return true;
        }
      }
      // 1) 再按书名点卡片标题
      let clicked = await clickByText(this.cdp, [title.slice(0, 8)], { maxLen: 30 }).catch(function () { return ''; });
      if (!clicked) {
        // 2) 退而求其次：点「作品管理」再找
        const nav = await clickByText(this.cdp, ['作品管理', '我的作品', '作品列表'], { maxLen: 8 }).catch(function () { return ''; });
        if (nav) {
          await sleep(1500);
          clicked = await clickByText(this.cdp, [title.slice(0, 8)], { maxLen: 30 }).catch(function () { return ''; });
        }
      }
      if (!clicked) continue;
      this.emit({ type: 'meta', text: '已点击作品「' + clicked + '」' });
      await sleep(1800);
      const href = await this.cdp.eval('location.href').catch(() => '');
      this.emit({ type: 'meta', text: '当前页面：' + String(href).replace(base, '') });
      // 3) 作品页里再点「写新章节 / 章节管理」入口（如果有）
      if (!/chapter/.test(String(href))) {
        const go = await clickByText(this.cdp, ['章节管理', '新建章节', '写新章节', '立即创作', '去创作', '继续创作'], { maxLen: 8 }).catch(function () { return ''; });
        if (go) { this.emit({ type: 'meta', text: '进入章节管理（' + go + '）' }); await sleep(1500); }
      }
      const has = await this.hasEditor();
      if (has) { this.emit({ type: 'meta', text: '已在《' + title + '》的编辑页' }); return true; }
      // DOM 兜底：直接点列表里这本书的「章节管理」链接，再看 URL 是否进到 /book/
      const linkHit = await clickByText(this.cdp, ['章节管理', '进入作品', '去写作', '管理作品'], { maxLen: 8 }).catch(function () { return ''; });
      if (linkHit) {
        await sleep(2000);
        const u2 = String(await this.cdp.eval('location.href').catch(() => ''));
        this.emit({ type: 'meta', text: '点「' + linkHit + '」后：' + u2.replace(base, '') });
        if (/chapter-manage/.test(u2) || /\/book\//.test(u2) || await this.hasEditor().catch(() => false)) {
          this.emit({ type: 'meta', text: '已进入《' + title + '》作品页' });
          return true;
        }
      }
      // 4) 有的站点作品页直接给「新建章节」按钮，交给 ensureChapterEditor
      const btn = await locate(this.cdp, 'newChapterBtn', this.sel('newChapterBtn')).catch(() => null);
      const nowUrl = String(await this.cdp.eval('location.href').catch(() => ''));
      if (btn && btn.ok && !/book-manage|\/main\/writer\/?$/.test(nowUrl)) {
        this.emit({ type: 'meta', text: '已进入作品页（可新建章节）' });
        return true;
      }
    }
    // 5) 落到读者端 /page/<id> 说明点错链接了：用 id 试几个作者端地址
    const finalUrl = String(await this.cdp.eval('location.href').catch(() => ''));
    const m = finalUrl.match(/\/page\/(\d{6,})/);
    if (m) {
      const id = m[1];
      this.emit({ type: 'meta', text: '落到读者页 /page/' + id + '，改用作者端地址重试' });
      // 番茄真实的章节管理地址形如：
      //   /main/writer/chapter-manage/7714341335389457470&<URL编码的书名>?type=1
      // 这是从实际日志里拿到的结构，优先试它，比猜 book/<id> 靠谱。
      const encTitle = encodeURIComponent(String(title || ''));
      const cands = [
        '/main/writer/chapter-manage/' + id + '&' + encTitle + '?type=1',
        '/main/writer/chapter-manage/' + id + '&' + encTitle,
        '/main/writer/chapter-manage/' + id,
        '/main/writer/book/' + id,
        '/main/writer/book/' + id + '/chapter',
        '/main/writer/book-manage/' + id,
      ];
      for (const c of cands) {
        await this.go(base + c);
        await sleep(1200);
        const url2 = String(await this.cdp.eval('location.href').catch(() => ''));
        this.emit({ type: 'meta', text: '试 ' + c + ' → ' + url2.replace(base, '') });
        if (await this.hasEditor().catch(() => false)) {
          this.emit({ type: 'meta', text: '已进入《' + title + '》编辑页（' + c + '）' });
          return true;
        }
        const nb = await locate(this.cdp, 'newChapterBtn', this.sel('newChapterBtn')).catch(() => null);
        if (nb && nb.ok) {
          this.emit({ type: 'meta', text: '此地址有「新建章节」，就它了：' + c });
          return true;
        }
      }
    }
    this.emit({ type: 'warn', text: '没能进入《' + title + '》的作品页，请在右侧浏览器确认作品是否存在' });
    return false;
  }

  /**
   * 在作品卡片上点「章节管理」或「作品相关 → 去写章节」。
   * 番茄工作台一张卡片区里既有书名也有这两个按钮，必须在同一个卡片内操作，不能全局按文案点。
   */
  async enterBookCard(title) {
    const RECT_FN = "(function (title, label) {\n  function txt(e) { return (e.textContent || '').replace(/\\s+/g, ' ').trim(); }\n  var all = document.querySelectorAll('div,span,h3,h4,a,section');\n  var card = null;\n  for (var i = 0; i < all.length; i++) {\n    if (txt(all[i]) === title) {\n      var p = all[i];\n      for (var k = 0; k < 8 && p; k++) {\n        p = p.parentElement;\n        if (p && /作品相关|章节管理/.test(txt(p))) { card = p; break; }\n      }\n      if (card) break;\n    }\n  }\n  if (!card) return null;\n  var nodes = card.querySelectorAll('button,div,span,a');\n  for (var j = 0; j < nodes.length; j++) {\n    if (txt(nodes[j]) === label) {\n      var r = nodes[j].getBoundingClientRect();\n      return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };\n    }\n  }\n  return null;\n})";
    const t = String(title);
    const human = require('../browser/human.js');
    // 1) 卡片上有「章节管理」就直接点它（真实鼠标点击）
    const cm = await this.cdp.eval('(' + RECT_FN + ')(' + JSON.stringify(t) + ', "章节管理")').catch(function () { return null; });
    if (cm && cm.w) {
      this.emit({ type: 'meta', text: '点击作品卡片上的「章节管理」' });
      await human.humanClick(this.cdp.wc, cm.x + cm.w / 2, cm.y + cm.h / 2);
      await sleep(1800);
      return 'chapter-manage';
    }
    // 2) 「作品相关」是悬停才展开的菜单：先把鼠标移上去，等菜单出现，再点「去写章节」
    const wr = await this.cdp.eval('(' + RECT_FN + ')(' + JSON.stringify(t) + ', "作品相关")').catch(function () { return null; });
    if (wr && wr.w) {
      this.emit({ type: 'meta', text: '鼠标悬停「作品相关」展开菜单' });
      await human.humanHover(this.cdp.wc, wr.x + wr.w / 2, wr.y + wr.h / 2);
      await sleep(1100);
      const item = await this.cdp.eval('(function(){' +
        'var ns=document.querySelectorAll("div,span,li,a,button");' +
        'for(var i=0;i<ns.length;i++){var tx=(ns[i].textContent||"").replace(/\\s+/g," ").trim();' +
        'if(tx==="去写章节"){var r=ns[i].getBoundingClientRect();if(r.width>10&&r.height>10)return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};}}' +
        'return null;})()').catch(function () { return null; });
      if (item) {
        this.emit({ type: 'meta', text: '点击「去写章节」' });
        await human.humanClick(this.cdp.wc, item.x, item.y);
        await sleep(2000);
        return 'go-write';
      }
      const go = await clickByText(this.cdp, ['去写章节', '写新章节'], { maxLen: 8 }).catch(function () { return ''; });
      if (go) { this.emit({ type: 'meta', text: '已点击「' + go + '」' }); await sleep(1800); return 'go-write'; }
      return 'hovered-no-item';
    }
    return 'no-card';
  }

  /**
   * 弹窗式多选标签（番茄「内容标签」）：点开 → 在「弹层范围内」按关键词选 chips → 点确认。
   * 关键点：必须先锁定弹层容器，否则会把标签下拉里的「都市」也当成 chip 点掉。
   */
  async pickChips(labelText, candidates, maxPick) {
    const wc = this.cdp.wc;
    const human = require('../browser/human.js');
    const label = String(labelText);

    // 1) 点开这一行的选择控件
    const open = await this.cdp.eval('(function(label){' +
      'var ns=document.querySelectorAll("div,span,label");' +
      'for(var i=0;i<ns.length;i++){var el=ns[i];if(el.children.length>1)continue;' +
      'if((el.textContent||"").trim()!==label)continue;' +
      'var row=el.closest("[class*=item],[class*=field]")||el.parentElement;' +
      'var ctl=row.querySelector("[class*=select],[class*=input],[class*=clickable],button")||row;' +
      'try{ctl.scrollIntoView({block:"center",behavior:"instant"});}catch(e){}' +
      'var r=ctl.getBoundingClientRect(); if(r.width>10) return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};}' +
      'return null;})(' + JSON.stringify(label) + ')').catch(function () { return null; });
    if (!open) return { ok: false, picked: [], reason: '没找到入口' };
    await human.humanClick(wc, open.x, open.y);
    await sleep(1300);

    // 2) 锁定弹层容器（可见、含 >=3 个短文本叶子节点，取面积最小）
    const scopeOk = await this.cdp.eval('(function(){' +
      'function vis(el){var r=el.getBoundingClientRect(); if(r.width<120||r.height<60) return false;' +
      'var s=getComputedStyle(el); return s.visibility!=="hidden"&&s.display!=="none"&&Number(s.opacity)!==0;}' +
      'function leaves(el){var n=0; var ns=el.querySelectorAll("span,li,button,div");' +
      'for(var i=0;i<ns.length;i++){var x=ns[i]; if(x.children.length) continue;' +
      'var t=(x.textContent||"").replace(/\\s+/g," ").trim(); if(t&&t.length<=8) n++;} return n;}' +
      'var best=null,bestArea=1e18;' +
      'var cands=document.querySelectorAll("[class*=modal],[class*=Modal],[class*=dialog],[class*=Dialog],[role=dialog],[class*=popup],[class*=Popup],[class*=drawer],[id*=modal],[id*=Modal],[id*=dialog],[id*=Dialog]");' +
      'for(var i=0;i<cands.length;i++){var el=cands[i]; if(!vis(el)) continue; if(leaves(el)<3) continue;' +
      'var r=el.getBoundingClientRect(); var a=r.width*r.height; if(a<bestArea){bestArea=a;best=el;}}' +
      'var olds=document.querySelectorAll("[data-ns-chips]"); for(var k=0;k<olds.length;k++) olds[k].removeAttribute("data-ns-chips");' +
      'if(best){ best.setAttribute("data-ns-chips","1"); return true; } return false;' +
      '})()').catch(function () { return false; });
    const SCOPE = scopeOk ? '[data-ns-chips]' : 'body';
    // 弹层常常在屏幕外，先滚进视野，后面的坐标点击才有效
    await this.cdp.eval('(function(sel){var el=document.querySelector(sel);' +
      'if(el&&el.scrollIntoView){el.scrollIntoView({block:"center",behavior:"instant"});} return true;})(' + JSON.stringify(SCOPE) + ')').catch(function () { return false; });
    await sleep(350);

    // 3) 读候选 chips（只在弹层范围内）
    const chips = await this.cdp.eval('(function(sel){' +
      'var root=document.querySelector(sel)||document.body;' +
      'var ns=root.querySelectorAll("span,li,button,div");' +
      'var out=[];' +
      'for(var i=0;i<ns.length;i++){var el=ns[i];if(el.children.length)continue;' +
      'var t=(el.textContent||"").replace(/\\s+/g," ").trim(); if(!t||t.length>8)continue;' +
      'if(/^(确认|确定|取消|保存|下一步)$/.test(t))continue;' +
      'var r=el.getBoundingClientRect(); if(r.width<20||r.height<14)continue;' +
      'if(out.indexOf(t)<0) out.push(t);}' +
      'return out.slice(0,120);})(' + JSON.stringify(SCOPE) + ')').catch(function () { return []; });
    if (!chips.length) return { ok: false, picked: [], reason: '弹层里没有可选项' };

    const want = [];
    for (const c of (candidates || [])) {
      for (const chip of chips) {
        if (chip.indexOf(String(c).slice(0, 3)) >= 0 && want.indexOf(chip) < 0) want.push(chip);
      }
    }
    const limit = maxPick || 4;
    const pick = (want.length ? want : chips.slice(0, 2)).slice(0, limit);

    // 4) 逐个点选
    const picked = [];
    for (const name of pick) {
      const pos = await this.cdp.eval('(function(sel,name){' +
        'var root=document.querySelector(sel)||document.body;' +
        'var ns=root.querySelectorAll("span,li,button,div");' +
        'for(var i=0;i<ns.length;i++){var el=ns[i];if(el.children.length)continue;' +
        'var t=(el.textContent||"").replace(/\\s+/g," ").trim(); if(t!==name)continue;' +
        'var r=el.getBoundingClientRect(); if(r.width<20||r.height<14)continue;' +
        'return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};} return null;' +
        '})(' + JSON.stringify(SCOPE) + ',' + JSON.stringify(name) + ')').catch(function () { return null; });
      if (!pos) continue;
      await human.humanClick(wc, pos.x, pos.y);
      picked.push(name);
      await sleep(320);
    }

    // 5) 确认（优先点弹层里的确认按钮）
    let conf = '';
    if (scopeOk) {
      const pos2 = await this.cdp.eval('(function(){' +
        'var root=document.querySelector("[data-ns-chips]"); if(!root) return null;' +
        'var ns=root.querySelectorAll("button,span,div");' +
        'for(var i=0;i<ns.length;i++){var el=ns[i];if(el.children.length)continue;' +
        'var t=(el.textContent||"").trim(); if(t!=="确认"&&t!=="确定")continue;' +
        'var r=el.getBoundingClientRect(); if(r.width<20)continue;' +
        'return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};} return null;})()').catch(function () { return null; });
      if (pos2) { await human.humanClick(wc, pos2.x, pos2.y); conf = '确认'; }
    }
    if (!conf) conf = await clickByText(this.cdp, ['^确认$', '^确定$'], { maxLen: 4 }).catch(function () { return ''; });
    await sleep(800);
    return { ok: picked.length > 0, picked: picked, reason: conf ? '' : '没找到确认按钮' };
  }

  /**
   * 上传封面：点「选择封面」→ 找到 file input → 通过 CDP 设置文件 → 点确认。
   * 番茄要求封图为 600×800 左右的 jpg/png。
   */
  async uploadCover(filePath, opts) {
    opts = opts || {};
    if (!filePath) return { ok: false, why: '没有配置封面图片' };
    const fs = require('fs');
    if (!fs.existsSync(filePath)) return { ok: false, why: '封面文件不存在：' + filePath };
    const wc = this.cdp.wc;

    // 有些站点的 file input 常驻在 DOM 里（隐藏），直接设置即可
    const hasInput = await this.cdp.eval('(function(){var fs=document.querySelectorAll(\'input[type=file]\');return fs.length})()').catch(function () { return 0; });
    if (!hasInput) {
      const by = await clickByText(this.cdp, ['选择封面', '上传封面', '点击上传', '选择图片'], { maxLen: 10 }).catch(function () { return ''; });
      if (by) { this.emit({ type: 'meta', text: '已点击「' + by + '」' }); await sleep(1200); }
    }
    const idx = await this.cdp.eval('(function(){var fs=document.querySelectorAll(\'input[type=file]\');return fs.length})()').catch(function () { return 0; });
    if (!idx) return { ok: false, why: '页面上没有文件选择控件' };

    // 用 CDP 直接把文件塞进第一个 file input（绕过系统对话框）
    await this.cdp.attach();
    const doc = await this.cdp.send('DOM.getDocument', { depth: -1 });
    const q = await this.cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: 'input[type=file]' });
    if (!q || !q.nodeId) return { ok: false, why: '定位文件控件失败' };
    await this.cdp.send('DOM.setFileInputFiles', { files: [filePath], nodeId: q.nodeId });
    this.emit({ type: 'meta', text: '已选择封面：' + require('path').basename(filePath) });
    await sleep(2500);

    // 关掉裁剪/预览弹层
    const okBtn = await clickByText(this.cdp, ['^确认$', '^确定$', '^完成$', '^保存$', '^使用$'], { maxLen: 6 }).catch(function () { return ''; });
    if (okBtn) this.emit({ type: 'meta', text: '封面弹层已确认「' + okBtn + '」' });
    await sleep(1500);
    return { ok: true, why: '已上传' };
  }

  /**
   * 当前章节页面上是否已经存在同名章节（避免重复发布同一章）。
   * 只在本地区判断为"未发布"、但平台其实已有时才有意义。
   */
  async chapterExists(title) {
    const t = String(title || '').replace(/\s/g, '');
    if (t.length < 2) return false;
    const key = t.slice(0, Math.min(10, t.length));
    // 表格里「待发布 / 草稿」的行不算已发布（真机踩过：把待发布当已发布，直接跳过，平台上其实没发出去）
    const hit = await this.cdp.eval('(function(k){' +
      'var trs=document.querySelectorAll("tr");' +
      'for(var i=0;i<trs.length;i++){var tr=trs[i];' +
      'var tt=(tr.innerText||"").replace(/\\s/g,"");' +
      'if(tt.indexOf(k)<0) continue;' +
      'if(/待发布|草稿|未发布/.test(tr.innerText||"")) continue;' +
      'return true;}' +
      'var txt=(document.body?document.body.innerText:"").replace(/\\s/g,"");' +
      'if(/待发布|草稿箱/.test(txt)) return false;' +
      'var ins=document.querySelectorAll("input,textarea,[contenteditable=true]");' +
      'for(var i=0;i<ins.length;i++){ var v=String(ins[i].value||ins[i].innerText||"").replace(/\\s/g,""); if(v.indexOf(k)>=0) return false; }' +
      'return txt.indexOf(k)>=0; })(' + JSON.stringify(key) + ')').catch(function () { return false; });
    return !!hit;
  }

  /**
   * 章节管理页里已经有这一章，但状态是「待发布 / 草稿」：直接打开它继续发布，
   * 不要再新建一章（新建会留下重复的待发布章节）。
   * @returns {Promise<boolean>} 是否成功打开该章的编辑页
   */
  async openPendingChapter(title) {
    const t = String(title || '').replace(/\s/g, '');
    if (t.length < 2) return false;
    const key = t.slice(0, Math.min(10, t.length));
    const href = await this.cdp.eval('(function(k){' +
      'var trs=document.querySelectorAll("tr");' +
      'for(var i=0;i<trs.length;i++){var tr=trs[i];' +
      'var tt=(tr.innerText||"").replace(/\\s/g,"");' +
      'if(tt.indexOf(k)<0) continue;' +
      'if(!/待发布|草稿|未发布/.test(tr.innerText||"")) continue;' +
      'var a=tr.querySelector("a[href*=publish]")||tr.querySelector("a[href]")||tr.querySelector("a"); if(!a) continue;' +
      'var h=a.getAttribute("href")||""; return h;} return "";})(' + JSON.stringify(key) + ')').catch(function () { return ''; });
    if (!href) return false;
    this.emit({ type: 'meta', text: '平台上已有「待发布」的这一章，直接打开继续发布（不再新建）' });
    // 点行内链接经常是新开标签页（当前视图不跳转），所以直接按 href 导航
    if (/^https?:|^\//.test(href)) {
      const origin = String(await this.cdp.eval('location.origin').catch(function () { return ''; }));
      const abs = /^https?:/i.test(href) ? href : (origin + href);
      try { await this.go(abs); } catch (e) { this.emit({ type: 'warn', text: '打开待发布章节失败：' + e.message }); }
    }
    for (let i = 0; i < 12; i++) {
      await sleep(1000);
      if (await this.hasEditor().catch(function () { return false; })) return true;
    }
    return false;
  }

  /**
   * 平台作品列表里是否已经有这本（同名）书。
   * 用途：重复跑自动创作时不要重复建书，直接复用已有作品。
   */
  async findExistingBook(title) {
    const t = String(title || '').replace(/\s/g, '');
    if (!t) return false;
    const base = this.base();
    const listUrl = base + (this.cfg.managePath || this.cfg.workbenchPath || '/');
    try {
      await this.go(listUrl);
      await sleep(1200);
      const key = t.slice(0, Math.min(8, t.length));
      const hit = await this.cdp.eval('(function(k){' +
        'var txt=(document.body?document.body.innerText:"").replace(/\\s/g,"");' +
        'if(txt.indexOf(k)<0) return false;' +
        // 排除"新建/输入书名"这类输入框里的残留
        'var ins=document.querySelectorAll("input,textarea");' +
        'for(var i=0;i<ins.length;i++){ if(String(ins[i].value||"").replace(/\\s/g,"").indexOf(k)>=0) return false; }' +
        'return true; })(' + JSON.stringify(key) + ')').catch(function () { return false; });
      return !!hit;
    } catch (e) {
      return false;
    }
  }

  /** 推断目标读者：题材/标签里出现女频词就是女频，其余按男频 */
  guessGender(meta) {
    if (!meta) return '';
    if (meta.targetReader === '男频' || meta.targetReader === '女频') return meta.targetReader;
    const text = [meta.genre, meta.subGenre, meta.category].concat(meta.tags || []).filter(Boolean).join(' ');
    if (/言情|古言|现言|仙侠言情|甜宠|虐恋|宫斗|宅斗|婚恋|总裁|青梅|校园|青春|女性|大女主|种田|团宠|真假千金/.test(text)) return '女频';
    return '男频';
  }

  /** 读回某个字段当前的值（只在配置了选择器时可读，用于校验是否真的填进去了） */
  async readField(kind) {
    const sel = this.sel(kind);
    if (!sel) return '';
    return this.cdp.eval('(function(s){ var el = document.querySelector(s); if (!el) return ""; return String(el.value === undefined ? el.textContent : el.value); })(' + JSON.stringify(sel) + ')').catch(function () { return ''; });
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

  /** 确保处于章节编辑页；不在作品页时给出可执行的提示，而不是无脑重试 */
  /** 关掉挡在前面的提示弹层（番茄常在页面中央弹「我知道了」这类公告，会把点击吃掉） */
  async dismissBlockingModals() {
    for (let round = 0; round < 3; round++) {
      const hit = await this.cdp.eval('(function(){' +
        'var words=["我知道了","知道了","我知道了。","我已知晓","关闭","跳过"];' +
        'var ns=document.querySelectorAll("button,a,span,div[role=button]");' +
        'for(var i=0;i<ns.length;i++){var el=ns[i];if(el.children.length>1)continue;' +
        'var t=(el.textContent||"").replace(/\\s+/g," ").trim();' +
        'if(words.indexOf(t)<0)continue;var r=el.getBoundingClientRect();' +
        'if(r.width<20||r.height<12)continue;' +
        'if(r.top<0||r.left<0)continue;' +
        'el.scrollIntoView({block:"center",behavior:"instant"});' +
        'el.click(); return t;}' +
        'return "";})()').catch(function () { return ''; });
      if (!hit) break;
      this.emit({ type: 'meta', text: '已关闭提示弹层「' + hit + '」' });
      await sleep(700);
    }
  }

  async ensureChapterEditor(index) {
    if (await this.hasEditor()) {
      const href0 = String(await this.cdp.eval('location.href').catch(function () { return ''; }));
      // 停在「某个已有章节」的编辑页（URL 带章节 id）时，绝不能把新章节写进去
      if (!/\/publish\/[0-9A-Za-z]+/.test(href0)) return true;
      this.emit({ type: 'warn', text: '当前停在已有章节的编辑页，先回章节管理再新建' });
      await this.backToChapterManage();
    }
    // 已经在本书里就只补一步「回章节管理」，别再走作品列表 → 点卡片 → 读链接那一整套
    if (this.bookNav && this.bookNav.url) {
      const href1 = String(await this.cdp.eval('location.href').catch(function () { return ''; }));
      if (!/chapter-manage/.test(href1)) await this.gotoChapterManage();
    }
    await this.dismissBlockingModals();
    // 新建章节也可能触发验证
    await this.waitCaptcha({ captchaTimeoutMs: 60000 }).catch(function () {});

    // 番茄真实结构：「新建章节」是个 <a href="/main/writer/<书号>/publish/?enter_from=newchapter">，
    // 点按钮不一定触发跳转，直接读 href 跳过去最稳。
    const anchor = await this.cdp.eval('(function(){' +
      'var ns=document.querySelectorAll("a[href]");' +
      'for(var i=0;i<ns.length;i++){var el=ns[i];' +
      'var t=(el.textContent||"").replace(/\\s+/g," ").trim();' +
      'if(t!=="新建章节"&&t!=="写新章节"&&t!=="新建分卷") continue;' +
      'var h=el.getAttribute("href")||""; if(h.length<4) continue;' +
      'var r=el.getBoundingClientRect(); if(r.width<8) continue;' +
      'return h;} return "";})()').catch(function () { return ''; });
    if (anchor) {
      const origin = String(await this.cdp.eval('location.origin').catch(function () { return ''; }));
      const url = /^https?:/i.test(anchor) ? anchor : (origin + anchor);
      this.emit({ type: 'meta', text: '「新建章节」是链接，直接跳到 ' + url });
      try { await this.go(url); } catch (e) { this.emit({ type: 'warn', text: '跳转失败：' + e.message }); }
      for (let i = 0; i < 20; i++) {
        await sleep(1000);
        if (await this.hasEditor().catch(function () { return false; })) {
          this.emit({ type: 'nav', text: '已进入第' + index + '章编辑页' });
          return true;
        }
      }
      this.emit({ type: 'warn', text: '跳到新建章节页后仍未见编辑区：' + String(await this.cdp.eval('location.href').catch(function () { return ''; })) });
    }

    // DOM 方案没成再走纯视觉：OCR 找到「新建章节/写新章节」直接点（慢，放在最后）
    try {
      const ocr = require('./ocrflow.js');
      const by = await ocr.openEditor(this.cdp.wc);
      if (by) {
        this.emit({ type: 'meta', text: '视觉点击：' + by });
        await sleep(1500);
        if (await this.hasEditor()) { this.emit({ type: 'nav', text: '已进入第' + index + '章编辑页' }); return true; }
      }
    } catch (e) { /* 视觉失败继续走 DOM */ }
    await this.dismissBlockingModals();

    const doc = await clickButton(this.cdp, 'newChapterBtn', this.sel('newChapterBtn'), 6000).catch(() => null);
    if (!doc) {
      const href = String(await this.cdp.eval('location.href').catch(() => ''));
      const onList = /book-manage|\/main\/writer\/?$/.test(href) || /作品管理/.test(await this.cdp.eval('(document.body?document.body.innerText:"").slice(0,200)').catch(() => ''));
      if (onList) throw new Error('当前在作品列表页，还没进入具体作品（请在「作品管理」里点进这本书，或让程序自动进入）');
      throw new Error('未找到「新建章节」入口（不在章节编辑页）');
    }
    // 番茄编辑器是异步渲染的，点完按钮不会立刻出现输入区，这里等一会儿再判
    for (let i = 0; i < 15; i++) {
      await sleep(1000);
      if (await this.hasEditor().catch(() => false)) {
        this.emit({ type: 'nav', text: '已进入第' + index + '章编辑页' });
        return true;
      }
    }
    this.emit({ type: 'warn', text: '点了「新建章节」但 15 秒内没出现编辑区' });
    return false;
  }

  /**
   * 清理「草稿箱」里的测试草稿（只删关键词命中的，绝不碰正式章节）。
   * 番茄：章节管理 → 草稿箱 → 行尾 .tomato-delete → arco-modal「确定删除该草稿内容？」→ 删除
   * 注意：弹层按钮是 <span> 且常渲染在视口上方（y 为负），必须滚动 + 真实鼠标点击。
   */
  async cleanDrafts(keywords) {
    const words = (keywords && keywords.length) ? keywords : ['墨引自检', '未命名草稿'];
    const sleepMs = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    const self = this;

    const countDrafts = async function () {
      const t = String(await self.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; }));
      if (t.indexOf('暂无草稿') >= 0) return 0;
      const i = t.indexOf('共');
      if (i < 0) return -1;
      const j = t.indexOf('篇草稿', i);
      if (j < 0) return -1;
      const n = parseInt(t.slice(i + 1, j).replace(/[^0-9]/g, ''), 10);
      return isNaN(n) ? -1 : n;
    };
    // 关掉所有残留的确认弹层
    const closeModals = async function () {
      for (let k = 0; k < 25; k++) {
        const ok = await self.cdp.eval('(function(){' +
          'var s=document.querySelectorAll("span"); var c=null;' +
          'for(var i=0;i<s.length;i++){var e=s[i]; if(e.children.length) continue;' +
          'if((e.textContent||"").trim()!=="取消") continue;' +
          'var p=e,g=0,hit=false; while(p&&g<12){ if((p.textContent||"").indexOf("不可恢复")>=0){hit=true;break;} p=p.parentElement; g++; }' +
          'if(hit) c=e;}' +
          'if(!c) return false; c.click(); return true;})()').catch(function () { return false; });
        if (!ok) break;
        await sleepMs(400);
      }
      await sleepMs(500);
    };

    // 1) 进章节管理
    let href = String(await this.cdp.eval('location.href').catch(function () { return ''; }));
    if (!/chapter-manage/.test(href)) {
      const ok0 = await this.openBook(this.lastMeta || {}, {}).catch(function () { return false; });
      if (!ok0) return { ok: false, deleted: [], why: '没能进入作品章节页' };
      await sleepMs(2000);
    }
    // 2) 切草稿箱
    await this.cdp.eval('(function(){var ns=document.querySelectorAll("div,span,a,button");' +
      'for(var i=0;i<ns.length;i++){var t=(ns[i].textContent||"").replace(/\\s+/g," ").trim();' +
      'if(t==="草稿箱"&&ns[i].children.length<=1){ns[i].click();return true;}}return false;})()').catch(function () { return false; });
    // 等表格真的渲染出数据行（不能只看文字「共N篇草稿」）
    for (let w = 0; w < 25; w++) {
      await sleepMs(1000);
      const st = await this.cdp.eval('(function(){var t=document.body?document.body.innerText:"";' +
        'var m=t.match(/共(\\d+)篇草稿/); var n=m?parseInt(m[1].replace(/[^0-9]/g,""),10):-1;' +
        'if(t.indexOf("暂无草稿")>=0) n=0;' +
        'return {n:n, rows:document.querySelectorAll("tr").length};})()').catch(function () { return null; });
      if (st && (st.n === 0 || (st.n > 0 && st.rows >= 2))) break;
    }

    const deleted = [];
    let lastCount = await countDrafts();
    for (let round = 0; round < 10; round++) {
      await closeModals();
      const before = await countDrafts();
      if (before === 0) break;

      // 点该行删除图标
      // 先 hover 该行（番茄的删除图标 hover 才出现），再点图标
      const hit = await this.cdp.eval('(function(words){' +
        'var trs=document.querySelectorAll("tr");' +
        'for(var i=0;i<trs.length;i++){var tr=trs[i];' +
        'var t=(tr.textContent||"").replace(/\\s+/g," ").trim();' +
        'var hit=false; for(var k=0;k<words.length;k++){ if(t.indexOf(words[k])>=0){hit=true;break;} }' +
        'if(!hit) continue;' +
        '["mouseover","mouseenter","mousemove"].forEach(function(tp){tr.dispatchEvent(new MouseEvent(tp,{bubbles:true}));});' +
        'var d=tr.querySelector(".tomato-delete,.icon-delete,[class*=delete]");' +
        'if(!d) return {err:"NOICON",t:t.slice(0,25)};' +
        'try{d.scrollIntoView({block:"center",behavior:"instant"});}catch(e){}' +
        'var r=d.getBoundingClientRect();' +
        'return {ok:true,t:t.slice(0,25),x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:Math.round(r.width)};} return {err:"NOROW"};})(' + JSON.stringify(words) + ')').catch(function () { return { err: 'EX' }; });
      this.emit({ type: 'meta', text: '定位草稿行：' + JSON.stringify(hit) });
      if (!hit || hit.err) break;
      // 图标用 DOM click（arco 表格里实测可用）；实在不行再补真实鼠标
      const opened = await this.cdp.eval('(function(words){' +
        'var trs=document.querySelectorAll("tr");' +
        'for(var i=0;i<trs.length;i++){var t=(trs[i].textContent||"").replace(/\\s+/g," ").trim();' +
        'var hit=false; for(var k=0;k<words.length;k++){ if(t.indexOf(words[k])>=0){hit=true;break;} }' +
        'if(!hit) continue;' +
        'var d=trs[i].querySelector(".tomato-delete,.icon-delete,[class*=delete]");' +
        'if(!d) return false; d.click(); return true;} return false;})(' + JSON.stringify(words) + ')').catch(function () { return false; });
      if (!opened && hit.x >= 0) { await this.cdp.click(hit.x, hit.y); }
      await sleepMs(2400);

      // 确认：找到弹层里的「删除」span，滚进视口后用真实鼠标点
      // 弹层常被页面滚动推到屏幕外（y 为负）：先把页面与弹层容器都滚回可见区
      await this.cdp.eval('(function(){' +
        'try{window.scrollTo(0,0);}catch(e){}' +
        'var ms=document.querySelectorAll("[class*=modal],[class*=dialog],[class*=confirm]");' +
        'for(var i=0;i<ms.length;i++){ var m=ms[i];' +
        '  if((m.textContent||"").indexOf("不可恢复")<0) continue;' +
        '  try{m.scrollIntoView({block:"center",behavior:"instant"});}catch(e){}' +
        '  var p=m.parentElement,g=0;' +
        '  while(p&&g<8){ var st=getComputedStyle(p);' +
        '    if((st.overflowY==="auto"||st.overflowY==="scroll")&&p.scrollHeight>p.clientHeight+5){ p.scrollTop=p.scrollHeight; }' +
        '    p=p.parentElement;g++; }' +
        '}' +
        'return true;})()').catch(function () { return false; });
      await sleepMs(600);
      // 只取「视口内可见」的删除按钮（页面里常有多个残留弹层，负坐标的是不可见的）
      const pos = await this.cdp.eval('(function(){' +
        'var vw=window.innerWidth||1200, vh=window.innerHeight||800;' +
        'var s=document.querySelectorAll("span"); var best=null;' +
        'for(var i=0;i<s.length;i++){var e=s[i]; if(e.children.length) continue;' +
        'if((e.textContent||"").trim()!=="删除") continue;' +
        'var p=e,g=0,ok=false; while(p&&g<14){ if((p.textContent||"").indexOf("不可恢复")>=0){ok=true;break;} p=p.parentElement; g++; }' +
        'if(!ok) continue;' +
        'var r=e.getBoundingClientRect();' +
        'if(r.width<6) continue;' +
        'var cx=r.x+r.width/2, cy=r.y+r.height/2;' +
        'if(cx>=0&&cy>=0&&cx<=vw&&cy<=vh){ var vis=getComputedStyle(e).visibility; if(vis!=="hidden") best={x:Math.round(cx),y:Math.round(cy),w:Math.round(r.width)}; }}' +
        'return best;})()').catch(function () { return null; });
      if (pos && pos.x >= 0 && pos.y >= 0 && pos.w > 0) {
        await this.cdp.click(pos.x, pos.y);
      } else {
        // 弹层按钮在负坐标（页面把弹层推到屏幕外）时，直接派发完整指针事件序列
        await this.cdp.eval('(function(){var s=document.querySelectorAll("span");var tg=null;' +
          'for(var i=0;i<s.length;i++){var e=s[i];if(e.children.length)continue;' +
          'if((e.textContent||"").trim()!=="删除")continue;' +
          'var p=e,g=0,ok=false;while(p&&g<12){if((p.textContent||"").indexOf("不可恢复")>=0){ok=true;break;}p=p.parentElement;g++;}' +
          'if(ok) tg=e;} if(!tg) return false;' +
          'var r=tg.getBoundingClientRect();var cx=r.x+r.width/2,cy=r.y+r.height/2;' +
          '["pointerover","pointerenter","pointerdown","mousedown","pointerup","mouseup","click"].forEach(function(tp){' +
          'var ev=(tp.indexOf("pointer")===0)?new PointerEvent(tp,{bubbles:true,cancelable:true,clientX:cx,clientY:cy,pointerId:1,pointerType:"mouse",isPrimary:true}):new MouseEvent(tp,{bubbles:true,cancelable:true,clientX:cx,clientY:cy,button:0});' +
          'tg.dispatchEvent(ev);});return true;})()').catch(function () { return false; });
      }
      const after = await countDrafts();
      deleted.push({ name: hit, before: before, after: after });
      this.emit({ type: 'meta', text: '删除测试草稿：' + hit + '（' + before + ' → ' + after + '）' });
      if (after < 0 || after === before) {
        // 没减少：可能点错/弹层未响应，关弹层后再试一次
        await closeModals();
      }
      lastCount = after;
    }
    await closeModals();
    const finalCount = await countDrafts();
    return { ok: deleted.length > 0 && (finalCount === 0 || finalCount < (deleted[0] ? deleted[0].before : 99)), deleted: deleted, finalCount: finalCount };
  }
  /**
   * 删除平台上命中关键词的章节（主要用于清理测试章节）。
   * 番茄：章节管理 → 行尾 .tomato-delete → 弹层「删除」。
   */
  async deleteChapters(keywords) {
    const words = (keywords && keywords.length) ? keywords : ['墨引自检'];
    const sleepMs = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    const deleted = [];
    for (let round = 0; round < 10; round++) {
      const clicked = await this.cdp.eval('(function(words){' +
        'var trs=document.querySelectorAll("tr");' +
        'for(var i=0;i<trs.length;i++){var t=(trs[i].textContent||"").replace(/\\s+/g," ").trim();' +
        'var hit=false; for(var k=0;k<words.length;k++){ if(t.indexOf(words[k])>=0){hit=true;break;} }' +
        'if(!hit) continue;' +
        'var d=trs[i].querySelector(".tomato-delete,.icon-delete,[class*=delete]");' +
        'if(!d) continue; d.click(); return t.slice(0,30);} return "";})(' + JSON.stringify(words) + ')').catch(function () { return ''; });
      if (!clicked) break;
      await sleepMs(2200);
      const confirm = await this.cdp.eval('(function(){' +
        'var ss=document.querySelectorAll("span,button"); var tg=null;' +
        'for(var i=0;i<ss.length;i++){var e=ss[i]; if(e.children.length) continue;' +
        'var t=(e.textContent||"").trim(); if(t!=="删除"&&t!=="确定") continue;' +
        'var p=e,g=0,ok=false; while(p&&g<12){ if(p!==e&&(p.textContent||"").indexOf("删除")>=0){ok=true;break;} p=p.parentElement; g++; }' +
        'if(ok) tg=e;}' +
        'if(!tg) return ""; var r=tg.getBoundingClientRect(); var cx=r.x+r.width/2, cy=r.y+r.height/2;' +
        '["pointerover","pointerenter","pointerdown","mousedown","pointerup","mouseup","click"].forEach(function(tp){' +
        'var ev=(tp.indexOf("pointer")===0)?new PointerEvent(tp,{bubbles:true,cancelable:true,clientX:cx,clientY:cy,pointerId:1,pointerType:"mouse",isPrimary:true}):new MouseEvent(tp,{bubbles:true,cancelable:true,clientX:cx,clientY:cy,button:0});' +
        'tg.dispatchEvent(ev);}); return (tg.textContent||"").trim();})()').catch(function () { return ''; });
      deleted.push({ name: clicked, confirm: confirm });
      this.emit({ type: 'meta', text: '已删除章节：' + clicked + (confirm ? '（' + confirm + '）' : '') });
      await sleepMs(2600);
    }
    return { ok: deleted.length > 0, deleted: deleted, why: deleted.length ? '' : '没有匹配的章节' };
  }

  /** 等编辑器把内容存下来（番茄会显示「保存中 / 已保存」），避免没存完就点下一步 */
  async waitSaved(timeoutMs) {
    const limit = timeoutMs || 15000;
    const start = Date.now();
    while (Date.now() - start < limit) {
      const txt = String(await this.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; }));
      if (/已保存|已自动保存|保存成功/.test(txt)) return true;
      if (/保存中|正在保存/.test(txt)) { await sleep(600); continue; }
      // 没有保存提示的站点：短暂等待即可
      if (Date.now() - start > 2500) return true;
      await sleep(600);
    }
    return false;
  }

  /**
   * 识别章节编辑区的标题与正文。
   * 真实番茄（新版）：标题是 <input placeholder="请输入标题">，正文是 .ProseMirror；
   * 旧版/别的站点：标题是 contenteditable（占位「第 __ 章 请输入标题」），正文是最大的 contenteditable。
   */
  async pickChapterEls() {
    const pick = function () {
      function vis(el) {
        var r = el.getBoundingClientRect();
        if (r.width < 20 || r.height < 8) return false;
        var s = getComputedStyle(el);
        return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
      }
      function norm(s) { return String(s || '').replace(/[\s_\u00a0\u3000]/g, ''); }
      function rect(el) {
        var r = el.getBoundingClientRect();
        return {
          x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2),
          w: Math.round(r.width), h: Math.round(r.height), top: Math.round(r.y),
          isInput: el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'
        };
      }
      var SEL = 'input[type="text"], input[type="search"], input:not([type]), textarea, [contenteditable=""], [contenteditable="true"], .ProseMirror, .ql-editor';
      var eds = [].slice.call(document.querySelectorAll(SEL)).filter(vis);
      eds.sort(function (a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; });

      var title = null, body = null;
      // 1) 用占位文案认标题（「请输入标题」「章节标题」「第 N 章」）
      for (var i = 0; i < eds.length; i++) {
        var el = eds[i];
        var t = norm(el.textContent) + norm(el.getAttribute('data-placeholder')) + norm(el.getAttribute('placeholder'));
        var r = el.getBoundingClientRect();
        if (/请输入标题|章节标题|章节名|第.*章.*请输入/.test(t) && r.height < 220) { title = el; break; }
      }
      // 2) 再退一步：靠上的、单行的输入框当标题（避开 72px 的「序号」小输入框）
      if (!title) {
        for (var j = 0; j < eds.length; j++) {
          var e2 = eds[j], r2 = e2.getBoundingClientRect();
          var isInput = e2.tagName === 'INPUT' || e2.tagName === 'TEXTAREA';
          if (isInput && r2.width >= 200 && r2.height <= 90) { title = e2; break; }
        }
      }
      // 3) 正文：优先 ProseMirror/富文本，取最大面积
      var bestArea = 0;
      eds.forEach(function (el) {
        if (el === title) return;
        var r = el.getBoundingClientRect();
        var rich = /ProseMirror|ql-editor/.test(String(el.className) || '') || el.isContentEditable;
        var area = r.width * r.height;
        if (rich && area > bestArea) { bestArea = area; body = el; }
      });
      if (!body) {
        eds.forEach(function (el) {
          if (el === title) return;
          var r = el.getBoundingClientRect();
          if (r.height < 100) return;
          var area = r.width * r.height;
          if (area > bestArea) { bestArea = area; body = el; }
        });
      }
      var old = document.querySelectorAll('[data-ns-chap]');
      for (var k = 0; k < old.length; k++) old[k].removeAttribute('data-ns-chap');
      if (title) title.setAttribute('data-ns-chap', 'title');
      if (body) body.setAttribute('data-ns-chap', 'body');
      return {
        title: title ? rect(title) : null,
        body: body ? rect(body) : null,
        titleText: title ? String(title.value !== undefined ? title.value : title.textContent || '').slice(0, 60) : '',
        bodyLen: body ? String(body.value !== undefined ? body.value : body.innerText || '').length : 0,
        count: eds.length
      };
    };
    return this.cdp.eval('(' + pick.toString() + ')()').catch(function () { return null; });
  }

  /**
   * 填「章节序号」：番茄编辑页是「第 [序号框] 章」，该框只接受阿拉伯数字。
   * 不填会提示「章节序号只支持阿拉伯数字」，然后「下一步」点不动。
   * 该输入框常被顶栏推到屏幕外（坐标为负），因此用 DOM 聚焦 + 真实按键输入。
   */
  async fillChapterSerial(index) {
    const n = String(index == null ? '' : index).replace(/[^0-9]/g, '');
    if (!n) return false;
    const SEL = '"input.serial-input, input[class*=serial-input]"'.replace(/"/g, "'");
    const readVal = function () {
      return this.cdp.eval('(function(){var ns=document.querySelectorAll("input.serial-input, input[class*=serial-input]");' +
        'for(var i=0;i<ns.length;i++){var e=ns[i];if(/请输入标题/.test(String(e.getAttribute("placeholder")||""))) continue;' +
        'return String(e.value||"");} return "";})()').catch(function () { return ''; });
    }.bind(this);
    const focusSerial = function () {
      return this.cdp.eval('(function(){' +
        'var ns=document.querySelectorAll("input.serial-input, input[class*=serial-input]");' +
        'var serial=null;' +
        'for(var i=0;i<ns.length;i++){var e=ns[i];' +
        '  if(/请输入标题|标题/.test(String(e.getAttribute("placeholder")||""))) continue;' +
        '  var r=e.getBoundingClientRect(); if(r.width<20||r.width>140) continue;' +
        '  serial=e; break;}' +
        'if(!serial){ var ins=document.querySelectorAll("input[type=text],input:not([type])");' +
        '  for(var j=0;j<ins.length;j++){var k=ins[j],r2=k.getBoundingClientRect();' +
        '    if(r2.width>=20&&r2.width<=110&&r2.height<=60&&!/请输入标题/.test(String(k.getAttribute("placeholder")||""))){serial=k;break;}}}' +
        'if(!serial) return false;' +
        'try{serial.scrollIntoView({block:"center",behavior:"instant"});}catch(e){}' +
        'serial.focus(); try{serial.select();}catch(e){}' +
        'return true;})()').catch(function () { return false; });
    }.bind(this);

    // 有些站点（仿真站/七猫部分模板）根本没有「章节序号」输入框，这不算错误
    if (!(await focusSerial())) { this.emit({ type: 'meta', text: '章节序号：页面没有该字段，跳过' }); return 'nofield'; }
    await sleep(150);
    // 番茄会预填「下一个内部序号」（可能是 22 这种跟章号完全无关的数）。
    // 清不干净就会变成 2213 / 22，平台标题跟着变成第2213章、第22章 —— 真机出现过「传十几章变二十几章」。
    const setSerial = async function (val) {
      await this.cdp.eval('(function(v){' +
        'var ns=document.querySelectorAll("input.serial-input, input[class*=serial-input]");' +
        'var el=null;' +
        'for(var i=0;i<ns.length;i++){var e=ns[i];' +
        '  if(/请输入标题|标题/.test(String(e.getAttribute("placeholder")||""))) continue;' +
        '  var r=e.getBoundingClientRect(); if(r.width<20||r.width>140) continue; el=e; break;}' +
        'if(!el) return "noserial";' +
        'el.scrollIntoView({block:"center",behavior:"instant"});' +
        'el.focus();' +
        'try{el.select();}catch(e){}' +
        'try{document.execCommand("selectAll",false,null);document.execCommand("delete",false,null);}catch(e){}' +
        'try{document.execCommand("insertText",false,v);}catch(e){}' +
        'if(String(el.value||"")!==v){' +
        '  var d=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value");' +
        '  if(d&&d.set){d.set.call(el,v);}else{el.value=v;}' +
        '  el.dispatchEvent(new Event("input",{bubbles:true}));' +
        '  el.dispatchEvent(new Event("change",{bubbles:true}));' +
        '}' +
        'return String(el.value||"");})(' + JSON.stringify(val) + ')').catch(function () { return ''; });
    }.bind(this);
    let now = '';
    for (let attempt = 0; attempt < 3; attempt++) {
      now = String(await setSerial(n));
      if (now === n) break;
      await sleep(350);
    }
    if (now.indexOf(n) < 0) {
      await this.cdp.eval('(function(v){' +
        'var ns=document.querySelectorAll("input.serial-input, input[class*=serial-input]");' +
        'for(var i=0;i<ns.length;i++){var e=ns[i];if(/请输入标题/.test(String(e.getAttribute("placeholder")||""))) continue;' +
        'var d=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,"value");' +
        'if(d&&d.set){d.set.call(e,v);}else{e.value=v;}' +
        'e.dispatchEvent(new Event("input",{bubbles:true}));' +
        'e.dispatchEvent(new Event("change",{bubbles:true}));return true;} return false;})(' + JSON.stringify(n) + ')').catch(function () { return false; });
      await sleep(300);
      now = String(await readVal());
    }
    // 必须完全相等：「2213」里也含「13」，用 indexOf 会把错的当对的（真机踩过）
    const ok = String(now).trim() === n;
    this.emit({ type: ok ? 'meta' : 'warn', text: '章节序号：' + (now || '（空）') + (ok ? '' : '（应为 ' + n + '，没写进去就中止本章）') });
    // 返回三态：'ok' 写对了 / 'mismatch' 有字段但没写进去 / 'nofield' 没有该字段
    return ok ? 'ok' : 'mismatch';
  }

  async fillChapterTitle(rawTitle) {
    // 番茄/七猫的章节名有长度限制且不接受 \ / : * ? " < > | 这些字符
    const title = sanitizeChapterTitle(rawTitle, 30);
    if (!title) return false;

    const readTitle = function () {
      return this.cdp.eval('(function(){var el=document.querySelector(\'[data-ns-chap=title]\');if(!el)return "";' +
        'var v=(el.value!==undefined?el.value:(el.textContent||""));' +
        'return String(v).replace(/\\s/g,"")})()').catch(function () { return ''; });
    }.bind(this);

    for (let attempt = 0; attempt < 3; attempt++) {
      // 先把页面滚到顶部，标题通常在编辑器第一行，滚下去以后坐标会是负数点不中
      await this.cdp.eval('(function(){try{window.scrollTo(0,0);}catch(e){} return true;})()').catch(function () { return false; });
      await sleep(200);
      const els = await this.pickChapterEls();
      if (!els || !els.title) { await sleep(500); continue; }

      try {
        // 用 DOM 聚焦 + 全选，比坐标点击可靠（元素可能被顶栏盖住）
        const focused = await this.cdp.eval('(function(){' +
          'var el=document.querySelector(\'[data-ns-chap=title]\');if(!el)return false;' +
          'try{el.scrollIntoView({block:"center",behavior:"instant"});}catch(e){}' +
          'el.focus();' +
          'if(el.tagName==="INPUT"||el.tagName==="TEXTAREA"){ try{el.select();}catch(e){} }' +
          'else { try{var r=document.createRange();r.selectNodeContents(el);var s=window.getSelection();s.removeAllRanges();s.addRange(r);}catch(e){} }' +
          'return true;})()').catch(function () { return false; });
        if (!focused) { await sleep(400); continue; }
        await sleep(160);

        // 清空
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
        await sleep(80);
        await this.cdp.key('Backspace', 'Backspace', 8);
        await sleep(120);

        // 写入：先 insertText（对 contenteditable 有效），失败再逐字
        await this.cdp.wc.insertText(title);
        await sleep(300);
        let now = await readTitle();
        if (String(now).indexOf(String(title).replace(/\s/g, '').slice(0, 3)) >= 0) {
          this.emit({ type: 'meta', text: '章节名：' + String(now).slice(0, 18) });
          return true;
        }
        // input 元素直接设值（Arco/React 受控组件走原生 setter + input 事件）
        const okDirect = await this.cdp.eval('(function(t){' +
          'var el=document.querySelector(\'[data-ns-chap=title]\');if(!el)return false;' +
          'if(el.tagName!=="INPUT"&&el.tagName!=="TEXTAREA")return false;' +
          'var d=Object.getOwnPropertyDescriptor(el.tagName==="INPUT"?window.HTMLInputElement.prototype:window.HTMLTextAreaElement.prototype,"value");' +
          'if(d&&d.set){d.set.call(el,t);}else{el.value=t;}' +
          'el.dispatchEvent(new Event("input",{bubbles:true}));' +
          'el.dispatchEvent(new Event("change",{bubbles:true}));' +
          'return true;})(' + JSON.stringify(title) + ')').catch(function () { return false; });
        if (okDirect) {
          await sleep(350);
          now = await readTitle();
          if (String(now).indexOf(String(title).slice(0, 3)) >= 0) {
            this.emit({ type: 'meta', text: '章节名：' + String(now).slice(0, 18) });
            return true;
          }
        }
        // 最后逐字输入
        for (let ci = 0; ci < title.length; ci++) {
          await this.cdp.wc.insertText(title[ci]);
          await sleep(25);
        }
        await sleep(350);
        now = await readTitle();
        this.emit({ type: 'meta', text: '章节名（逐键）：' + (String(now).slice(0, 18) || '（空）') });
        if (String(now).indexOf(String(title).slice(0, 3)) >= 0) return true;
      } catch (e) {
        this.emit({ type: 'warn', text: '章节名填写失败（第' + (attempt + 1) + '次）：' + e.message });
      }
      await sleep(600);
    }
    // 兜底：原选择器方案
// 兜底：原选择器方案
    try {
      await typeInto(this.cdp, 'chapterTitle', this.sel('chapterTitle'), title, { fast: true, clear: true, focusDelayMs: 160 });
      return true;
    } catch (e) {
      this.emit({ type: 'warn', text: '章节名填写失败：' + e.message });
      return false;
    }
  }

  /** 把焦点和光标恢复到正文末尾（编辑器重渲染后继续输入用） */
  async refocusBody() {
    await this.pickChapterEls().catch(function () { return null; });
    return this.cdp.eval('(function(){' +
      'var el=document.querySelector(\'[data-ns-chap=body]\');' +
      'if(!el) return false;' +
      'el.focus();' +
      'try{ var r=document.createRange(); r.selectNodeContents(el); r.collapse(false);' +
      'var s=window.getSelection(); s.removeAllRanges(); s.addRange(r); }catch(e){}' +
      'return true; })()').catch(function () { return false; });
  }

  /** 正文结尾是否与目标文本结尾一致（比纯字数更可靠地判断"写完整了没"） */
  async bodyTail(tailKey) {
    if (!tailKey) return true;
    const got = await this.cdp.eval('(function(){var el=document.querySelector(\'[data-ns-chap=body]\');if(!el)return "";' +
      'var t=(el.tagName==="TEXTAREA"||el.tagName==="INPUT")?String(el.value||""):String(el.innerText||el.textContent||"");' +
      'return t.replace(/\\s/g,"");})()').catch(function () { return ''; });
    return String(got).indexOf(String(tailKey)) >= 0;
  }

  /** 读正文当前字数 */
  async bodyLen() {
    // 注意：textarea 的 innerText 是「初始文本」，不是当前值；必须优先取 value
    return this.cdp.eval('(function(){var el=document.querySelector(\'[data-ns-chap=body]\');if(!el)return 0;' +
      'var t=(el.tagName==="TEXTAREA"||el.tagName==="INPUT")?String(el.value||""):String(el.innerText||el.textContent||"");' +
      'return t.replace(/\\s/g,"").length})()').catch(function () { return 0; });
  }

  /**
   * 清空正文：先真实聚焦 + execCommand 全选删除，再退回 Ctrl+A + Delete 键；
   * 必须确认真的清空了 —— 编辑器里残留旧正文会让后续打字从中间插入，整章错位。
   */
  async clearBody() {
    const read = () => this.bodyLen();
    let n = await read();
    if (!n) return 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      await this.cdp.eval('(function(){' +
        'var el=document.querySelector(\'[data-ns-chap=body]\');if(!el)return 0;' +
        'var t=el;if(!t.isContentEditable){var d=el.querySelector(\'[contenteditable="true"]\');if(d)t=d;}' +
        't.focus();' +
        'try{var r=document.createRange();r.selectNodeContents(t);var s=window.getSelection();s.removeAllRanges();s.addRange(r);}catch(e){}' +
        'try{document.execCommand("delete");}catch(e){}' +
        'return 1;})()').catch(function () { return 0; });
      await sleep(180);
      n = await read();
      if (!n) return 0;
      // 回退：真实 Ctrl+A + Delete
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
      await sleep(90);
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
      await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46 });
      await sleep(220);
      n = await read();
      if (!n) return 0;
    }
    return n;
  }

  /**
   * 整段粘贴正文：写系统剪贴板 → 聚焦正文 → 发一次真实的 Ctrl+V。
   * 比逐字打字快几个数量级，而且 ProseMirror 只收到一次 paste，
   * 不会像逐字那样中途重排丢焦点（正文错位就是那么来的）。
   */
  async pasteBody(text) {
    const want = String(text || '');
    const els = await this.pickChapterEls();
    if (!els || !els.body) return 0;
    // 先把光标放到正文里（空文档 = 起始位置），再清空，确保粘贴落点是开头
    await this.cdp.eval('(function(){' +
      'var el=document.querySelector(\'[data-ns-chap=body]\');if(!el)return 0;' +
      'var t=el;if(!t.isContentEditable){var d=el.querySelector(\'[contenteditable="true"]\');if(d)t=d;}' +
      't.focus();' +
      'try{var r=document.createRange();r.selectNodeContents(t);r.collapse(false);var s=window.getSelection();s.removeAllRanges();s.addRange(r);}catch(e){}' +
      'return 1;})()').catch(function () { return 0; });
    const left = await this.clearBody();
    if (left > 20) return left; // 残留较多就不硬粘，交给上层退到分块写入
    try {
      const electron = require('electron');
      if (electron && electron.clipboard) electron.clipboard.writeText(want);
    } catch (e) {
      this.emit({ type: 'warn', text: '写剪贴板失败：' + e.message });
    }
    await sleep(120);
    let done = false;
    // 首选：CDP 发带 commands:['paste'] 的 Ctrl+V（走浏览器自己的粘贴命令，剪贴板内容直接落进编辑器）
    try {
      await this.cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86,
        modifiers: 2, commands: ['paste'],
      });
      await this.cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, nativeVirtualKeyCode: 86, modifiers: 2,
      });
      done = true;
    } catch (e) {}
    await sleep(300);
    if (done && (await this.bodyLen()) > 0) return await this.bodyLen();
    // 退一步：Electron 自己的粘贴命令
    const wc = this.cdp.wc;
    if (wc && typeof wc.paste === 'function') {
      try { wc.paste(); } catch (e) {}
      await sleep(300);
      if ((await this.bodyLen()) > 0) return await this.bodyLen();
    }
    // 再退：一次性 insertText（仍然不是逐字）
    if (wc && typeof wc.insertText === 'function') {
      try { wc.insertText(want); } catch (e) {}
      await sleep(400);
      if ((await this.bodyLen()) > 0) return await this.bodyLen();
    }
    return await this.bodyLen();
  }

  /**
   * 快速整段写入正文：清空后按 400 字分块 insertText，每块校验；
   * insertText 无效时退回 execCommand('insertText')（对 ProseMirror 类编辑器更可靠）。
   */
  async fillBodyFast(text) {
    const els = await this.pickChapterEls();
    if (!els || !els.body) return 0;
    await this.cdp.click(els.body.x, els.body.y);
    await sleep(250);
    const left = await this.clearBody();
    if (left > 0) this.emit({ type: 'warn', text: '整段写入前没能清空正文（残留 ' + left + ' 字），可能有重复内容' });

    const chunks = [];
    const paras = String(text).split(/\n+/).map(function (p) { return p.trim(); }).filter(Boolean);
    for (let pi = 0; pi < paras.length; pi++) {
      const s = paras[pi];
      // 按 400 字切块，超长段落再细分
      for (let i = 0; i < s.length; i += 400) chunks.push(s.slice(i, i + 400));
      // 最后一段后面不再补回车，否则末尾会多出一个空段
      if (pi < paras.length - 1) chunks.push('\n');
    }
    for (const c of chunks) {
      if (c === '\n') {
        // 不带 text:'\r'，避免 ProseMirror 一次 Enter 变两段
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await this.cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
        await sleep(40);
        continue;
      }
      try { await this.cdp.wc.insertText(c); } catch (e) {}
      await sleep(70);
    }
    let n = await this.bodyLen();
    if (n < String(text).replace(/\s/g, '').length * 0.9) {
      this.emit({ type: 'warn', text: 'insertText 只写入 ' + n + ' 字，改用 execCommand 兜底' });
      await this.cdp.eval('(function(t){ var el=document.querySelector(\'[data-ns-chap=body]\'); if(!el) return 0; el.focus(); document.execCommand("selectAll", false, null); document.execCommand("delete", false, null); document.execCommand("insertText", false, t); return (el.innerText||"").length; })(' + JSON.stringify(String(text)) + ')').catch(function () { return 0; });
      await sleep(600);
      n = await this.bodyLen();
    }
    return n;
  }

  /**
   * 写入正文：默认「复制粘贴」整段填入（快、稳），也可切换成逐字打字（拟人）。
   * 两种模式都要先清空并回读确认，写完再校验结尾是否一致。
   */
  async typeContent(content, opts, hooks) {
    await this.useDesktopViewport().catch(function () {});
    const typing = this.settings.get('typing');
    const els = await this.pickChapterEls();
    // paste = 直接复制粘贴（默认）；type = 逐字打字
    const mode = (opts && opts.mode) || this.settings.get('typing.mode', 'paste');
    if (els && els.body) {
      try {
        await this.cdp.click(els.body.x, els.body.y);
        await sleep(300);
        hooks = hooks || {};
        const want = String(content || '');
        const flatWant = want.replace(/\s/g, '');
        // 重试场景：先把已有正文彻底清空。旧正文没清干净时，打字会从中间插入，整章错位。
        const had = await this.bodyLen();
        // 空编辑器里 innerText 常残留占位符的几个字，<20 字就当它是空的，别为此丢掉粘贴
        if (had > 20) {
          this.emit({ type: 'meta', text: '正文已有 ' + had + ' 字，先清空再写' });
          const left = await this.clearBody();
          if (left > 0) {
            // 清不干净就别硬打：直接整段写入并校验，宁可少一点拟人也不能写错正文
            this.emit({ type: 'warn', text: '清空失败（残留 ' + left + ' 字），改用整段写入' });
            await this.fillBodyFast(want);
            await sleep(700);
            const nFast = await this.bodyLen();
            const okFast = await this.bodyTail(flatWant.slice(-24));
            this.emit({ type: 'meta', text: '整段写入：' + nFast + ' 字（目标 ' + flatWant.length + ' 字）' + (okFast ? '，结尾一致' : '，结尾仍不一致') });
            return { typed: nFast, mode: 'fast' };
          }
        }
        if (mode !== 'type') {
          // ===== 复制粘贴模式：整段一次贴进去，不打字 =====
          this.emit({ type: 'meta', text: '整段粘贴正文（' + flatWant.length + ' 字），不走逐字打字' });
          const tailKey0 = flatWant.slice(-24);
          let nPaste = await this.pasteBody(want);
          const lenOk = function (n) { return Math.abs(n - flatWant.length) <= 8; };
          let okPaste = (await this.bodyTail(tailKey0)) && lenOk(nPaste);
          this.emit({ type: 'meta', text: '粘贴结果：' + nPaste + ' 字（目标 ' + flatWant.length + ' 字）' + (okPaste ? '，结尾一致' : '，结尾不一致') });
          if (!okPaste) {
            this.emit({ type: 'warn', text: '粘贴后内容不完整，改用分块写入重试' });
            await this.clearBody();
            await this.fillBodyFast(want);
            await sleep(700);
            nPaste = await this.bodyLen();
            okPaste = await this.bodyTail(tailKey0);
            this.emit({ type: 'meta', text: '分块写入：' + nPaste + ' 字' + (okPaste ? '，结尾一致' : '，结尾仍不一致') });
          }
          if (hooks.onProgress) hooks.onProgress({ typed: flatWant.length, total: flatWant.length, percent: 100 });
          return { typed: nPaste, mode: 'paste', tailOk: okPaste };
        }

        const res = await typeInto(this.cdp, 'content', this.sel('content'), want, Object.assign({
          baseDelayMs: typing.baseDelayMs, jitterMs: typing.jitterMs,
          punctuationPauseMs: typing.punctuationPauseMs, paragraphPauseMs: typing.paragraphPauseMs,
          mistakeRate: typing.mistakeRate, burstEvery: typing.burstEvery, burstPauseMs: typing.burstPauseMs,
          speed: typing.speed || 1, focusDelayMs: typing.firstFocusDelayMs,
          refocus: () => this.refocusBody(), refocusEvery: 120,
        }, opts || {}), hooks).catch(function (e) { return { error: e.message }; });

        // 读回校验：字数不足 / 明显重复 / 结尾对不上 → 分块整段补写
        const flat = flatWant;
        const need = flat.length;
        const tailKey = flat.slice(-24);
        let got = await this.bodyLen();
        let tailOk = await this.bodyTail(tailKey);
        this.emit({ type: 'meta', text: '正文写入：' + got + ' 字（目标 ' + need + ' 字）' });
        for (let attempt = 1; attempt <= 2 && need > 50; attempt++) {
          // 以「结尾是否一致」为准：字数会受编辑器分段/空格统计影响，结尾对上才说明真写完了
          if (tailOk) break;
          const short = got < need * 0.9;
          const dup = got > need * 1.25;
          const why = dup ? '疑似重复（' + got + '/' + need + '）' : (short ? '不足（' + got + '/' + need + '）' : '结尾不符（' + got + '/' + need + '）');
          this.emit({ type: 'warn', text: '正文' + why + '，第 ' + attempt + ' 次整段重写' });
          const diag = await this.cdp.eval('(function(){var el=document.querySelector(\'[data-ns-chap=body]\');if(!el)return null;' +
            'var t=(el.tagName==="TEXTAREA"||el.tagName==="INPUT")?String(el.value||""):String(el.innerText||el.textContent||"");' +
            'return {n:t.length, head:t.slice(0,12), tail:t.slice(-12), tag:el.tagName};})()').catch(function () { return null; });
          if (diag) this.emit({ type: 'meta', text: '诊断：DOM ' + diag.n + ' 字符 / ' + diag.tag + '，头「' + diag.head + '」尾「' + diag.tail + '」' });
          const cmp = await this.cdp.eval('(function(w){var el=document.querySelector(\'[data-ns-chap=body]\');if(!el)return null;' +
            'var t=(el.tagName==="TEXTAREA"||el.tagName==="INPUT")?String(el.value||""):String(el.innerText||el.textContent||"");' +
            'var a=t.replace(/\\s/g,""), b=w.replace(/\\s/g,""); var i=0; while(i<a.length&&i<b.length&&a[i]===b[i])i++;' +
            'return {i:i, al:a.length, bl:b.length, aw:a.slice(Math.max(0,i-8),i+16), bw:b.slice(Math.max(0,i-8),i+16)};})(' + JSON.stringify(flat) + ')').catch(function () { return null; });
          if (cmp) this.emit({ type: 'meta', text: '诊断：第 ' + cmp.i + ' 字开始不同（DOM ' + cmp.al + ' / 目标 ' + cmp.bl + '）DOM「' + cmp.aw + '」目标「' + cmp.bw + '」' });
          await this.clearBody();
          await this.fillBodyFast(want);
          await sleep(700);
          got = await this.bodyLen();
          tailOk = await this.bodyTail(tailKey);
          this.emit({ type: 'meta', text: '重写后：' + got + ' 字' + (tailOk ? '，结尾一致' : '，结尾仍不一致') });
        }
        if (need > 50 && !tailOk && got < need * 0.9) {
          this.emit({ type: 'warn', text: '正文仍不完整（' + got + '/' + need + '），请检查编辑器是否限制了长度' });
        }
        return res;
      } catch (e) {
        this.emit({ type: 'warn', text: '正文（视觉）写入失败：' + e.message });
      }
    }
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
    // 番茄审核工作时间 7:00-24:00。夜间提交会卡在「审核中」，且无法修改/删除章节。
    // 除非显式 forceNight，否则拦下，避免把作者的书搞成僵尸章节。
    // 只对真实番茄生效：仿真站/沙盒没有审核流程，夜间也要能跑。
    const isRealFanqie = this.site === 'fanqie' ||
      /fanqienovel\.com/i.test(String(this.cfg && this.cfg.baseUrl || ''));
    const hour = new Date().getHours();
    if (isRealFanqie && hour < 7 && !opts.forceNight) {
      const msg = '现在是 ' + hour + ' 点，番茄审核工作时间为 7:00-24:00；此时发布会卡在「审核中」且无法删除，已自动跳过（置 forceNight 可强行发布）';
      this.emit({ type: 'warn', text: msg });
      return { ok: false, skipped: true, reason: msg };
    }
    // 弹层/按钮经常落在视口外，先切桌面视口再点，否则坐标点击全落空
    await this.useDesktopViewport();
    // 点「下一步」之前先等编辑器保存完，否则可能带着未落盘的内容跳走
    if (opts.waitSave !== false) {
      const saved = await this.waitSaved(opts.saveTimeoutMs || 15000).catch(function () { return false; });
      if (!saved) this.emit({ type: 'warn', text: '没看到「已保存」提示，仍然继续尝试发布' });
    }
    // 发布是风控最敏感的环节：先确认没有滑块/验证弹层
    await this.waitCaptcha({ isAborted: opts.isAborted, captchaTimeoutMs: 120000 }).catch(function (e) {
      throw new Error('发布前验证未通过：' + e.message);
    });
    const before = await this.currentWords();
    const urlBefore = this.cdp.wc.getURL();
    let clicked = false;
    // 编辑器的「下一步」常被顶栏/内层滚动容器推到视口外（y 为负），坐标点击会落空。
    await this.cdp.eval('(function(){try{window.scrollTo(0,0);}catch(e){}' +
      'var ns=document.querySelectorAll("button,a,div[role=button]");' +
      'for(var i=0;i<ns.length;i++){var e=ns[i];' +
      'var t=(e.textContent||"").replace(/\\s+/g," ").trim(); if(t!=="下一步") continue;' +
      'var p=e,g=0; while(p&&g<8){var st=getComputedStyle(p);' +
      'if((st.overflowY==="auto"||st.overflowY==="scroll")&&p.scrollHeight>p.clientHeight+10){' +
      'p.scrollTop=Math.max(0,e.getBoundingClientRect().top+p.scrollTop-60);break;} p=p.parentElement;g++;}' +
      'try{e.scrollIntoView({block:"center",behavior:"instant"});}catch(err){} break;}' +
      'return true;})()').catch(function () { return false; });
    await sleep(600);
    // ① 先尝试视口内的真实鼠标点击
    const posNext = await this.cdp.eval('(function(){' +
      'var ns=document.querySelectorAll("button,a,div[role=button]");' +
      'var vw=window.innerWidth||1200, vh=window.innerHeight||800;' +
      'for(var i=0;i<ns.length;i++){var e=ns[i];' +
      'var t=(e.textContent||"").replace(/\\s+/g," ").trim(); if(t!=="下一步") continue;' +
      'var r=e.getBoundingClientRect(); if(r.width<20) continue;' +
      'var cx=r.x+r.width/2, cy=r.y+r.height/2;' +
      'if(cx<0||cy<0||cx>vw||cy>vh) return null;' +
      'return {x:Math.round(cx),y:Math.round(cy)};} return null;})()').catch(function () { return null; });
    if (posNext) {
      await this.cdp.click(posNext.x, posNext.y);
      clicked = true;
      this.emit({ type: 'meta', text: '已点击「下一步」' });
      await sleep(2000);
    }
    // ② 仍在视口外 / 没点中：直接触发元素 click
    if (!clicked) {
      const did = await this.cdp.eval('(function(){var ns=document.querySelectorAll("button,a,div[role=button]");' +
        'for(var i=0;i<ns.length;i++){var e=ns[i];var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
        'if(t!=="下一步") continue; e.click(); return true;} return false;})()').catch(function () { return false; });
      if (did) {
        clicked = true;
        this.emit({ type: 'meta', text: '「下一步」在视口外，已用元素点击' });
        await sleep(2200);
      }
    }
    if (!clicked) {
      try {
        await clickButton(this.cdp, 'publishBtn', this.sel('publishBtn'), 4000);
        clicked = true;
      } catch (e) { /* 继续用文案兜底 */ }
    }
    if (!clicked) {
      // 番茄真实编辑器右上角是「下一步」，之后可能弹确认框
      clicked = !!(await clickByText(this.cdp, ['^下一步$', '^发布$', '^发布章节$', '^提交审核$', '^保存并发布$', '^完成$', '^确认发布$'], { maxLen: 8 }).catch(function () { return ''; }));
      if (clicked) { this.emit({ type: 'meta', text: '已点击「下一步/发布」' }); await sleep(1800); }
    }
    if (!clicked) {
      if (opts.allowDraft) {
        await clickButton(this.cdp, 'saveBtn', this.sel('saveBtn'), 4000);
        return { ok: true, mode: 'draft' };
      }
      throw new Error('未找到发布按钮（已尝试「下一步/发布/提交审核」）');
    }
    // 第二步：点「下一步」后番茄可能先弹「检测到你还有错别字未修改，是否确定提交？」。
    // 这个确认框会挡住后面的「内容检测方式」；两个弹层叠在一起时老逻辑会一直等到超时
    // （真机表现就是「未检测到发布成功的页面反馈」）。所以两种弹层放在同一个循环里连续处理。
    for (let w = 0; w < 18; w++) {
      const t = await this.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; });
      const txt = String(t);
      if (/错别字/.test(txt) && /是否确定提交/.test(txt)) {
        const passed = await clickByText(this.cdp, ['^提交$', '^确定$', '^继续提交$'], { maxLen: 4 }).catch(function () { return ''; });
        if (passed) this.emit({ type: 'meta', text: '错别字提示：已点「' + passed + '」继续提交' });
        await sleep(1600);
        continue;
      }
      if (/内容检测|基础检测|全面检测|发布设置|确认提交/.test(txt)) break;
      if (w === 6) {
        await this.cdp.eval('(function(){var ns=document.querySelectorAll("button,a,div[role=button]");' +
          'for(var i=0;i<ns.length;i++){var e=ns[i];var t2=(e.textContent||"").replace(/\\s+/g," ").trim();' +
          'if(t2!=="下一步") continue; e.click(); return true;} return false;})()').catch(function () { return false; });
        this.emit({ type: 'meta', text: '未出现内容检测框，再点一次「下一步」' });
      }
      await sleep(1000);
    }
    for (let round = 0; round < 4; round++) {
      await sleep(1400);
      const dt = await this.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; });
      if (!/内容检测|基础检测|全面检测/.test(String(dt))) break;
      const pick = await clickByText(this.cdp, ['^仅基础检测$', '^基础检测$'], { maxLen: 6 }).catch(function () { return ''; });
      if (pick) {
        this.emit({ type: 'meta', text: '内容检测：选择「' + pick + '」' });
        await sleep(2500);
        // 等待「检测暂无风险，可发布」出现
        for (let w = 0; w < 12; w++) {
          const t2 = await this.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; });
          if (/检测暂无风险|可发布或继续修改|检测完成/.test(String(t2))) { this.emit({ type: 'meta', text: '内容检测完成：暂无风险' }); break; }
          await sleep(1000);
        }
        break;
      }
      const anyOpt = await clickByText(this.cdp, ['基础检测', '全面检测'], { maxLen: 6 }).catch(function () { return ''; });
      if (anyOpt) { this.emit({ type: 'meta', text: '内容检测：选择「' + anyOpt + '」' }); await sleep(2500); break; }
      break;
    }

    // 第三步：发布设置（分卷 / 章节 / 是否使用AI）+「确认提交」
    // 关键：番茄这套面板是 arco 受控组件，element.click() 不生效，必须用真实鼠标坐标点击。
    await sleep(1500);
    // 真实鼠标点击：优先 BUTTON/LABEL（arco 的 span 文本不接收点击），并且要滚进视口
    const clickReal = async function (el, label) {
      const pos = await this.cdp.eval('(function(label){' +
        'var vw=window.innerWidth||1200, vh=window.innerHeight||800;' +
        'var scope=document.querySelectorAll("button,label,div[role=button]");' +
        'var hit=null, fallback=null;' +
        'for(var i=0;i<scope.length;i++){var e=scope[i];' +
        'var t=(e.textContent||"").replace(/\\s+/g," ").trim(); if(t!==label) continue;' +
        'var r=e.getBoundingClientRect(); if(r.width<8||r.height<8) continue;' +
        'var cx=r.x+r.width/2, cy=r.y+r.height/2;' +
        'if(cx<0||cy<0||cx>vw||cy>vh){ try{e.scrollIntoView({block:"center",behavior:"instant"});}catch(err){} ' +
        '  r=e.getBoundingClientRect(); cx=r.x+r.width/2; cy=r.y+r.height/2; }' +
        'if(cx>=0&&cy>=0&&cx<=vw&&cy<=vh){ hit={x:Math.round(cx),y:Math.round(cy),w:Math.round(r.width)}; break; }}' +
        // 再退一步：span 文本（坐标点其中心，通常仍在 label 内）
        'if(!hit){ var ss=document.querySelectorAll("span");' +
        '  for(var j=0;j<ss.length;j++){var e2=ss[j]; if(e2.children.length) continue;' +
        '    if((e2.textContent||"").trim()!==label) continue;' +
        '    var r2=e2.getBoundingClientRect(); var c2x=r2.x+r2.width/2, c2y=r2.y+r2.height/2;' +
        '    if(c2x>=0&&c2y>=0&&c2x<=vw&&c2y<=vh&&r2.width>2){ fallback={x:Math.round(c2x),y:Math.round(c2y),w:Math.round(r2.width)}; break; } } }' +
        'return hit||fallback;})(' + JSON.stringify(label) + ')').catch(function () { return null; });
      if (pos && pos.w > 0) { await this.cdp.click(pos.x, pos.y); return true; }
      return false;
    }.bind(this);

    const pageText0 = await this.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; });
    if (/发布设置|立即发布|定时发布|确认提交/.test(String(pageText0))) {
      // 3.1 是否使用AI：番茄要求必选，不选就永远提交不了（页面会一直提示「请选择是否使用 AI」）
      // 配置 default = 页面已选就尊重、没选就补「否」；也可以固定 yes / no。
      const aiWant = String(this.settings.get('publish.aiDeclare', 'default') || 'default');
      let aiLabel = aiWant === 'yes' ? '是' : (aiWant === 'no' ? '否' : '');
      const readAiChecked = async function () {
        return await this.cdp.eval('(function(){var rs=document.querySelectorAll(".arco-radio-checked");' +
          'for(var i=0;i<rs.length;i++){var t=(rs[i].textContent||"").trim(); if(t==="是"||t==="否") return t;} return "";})()').catch(function () { return ''; });
      }.bind(this);
      if (!aiLabel) {
        const curAi0 = await readAiChecked();
        aiLabel = (curAi0 === '是' || curAi0 === '否') ? '' : '否';
      }
      if (aiLabel) {
        const aiSel = await this.cdp.eval('(function(){' +
          'var labels=document.querySelectorAll("label.arco-radio,[class*=arco-radio]");' +
          'for(var i=0;i<labels.length;i++){var e=labels[i];' +
          'var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
          'if(t!==' + JSON.stringify(aiLabel) + ') continue;' +
          'var inp=e.querySelector("input[type=radio]");' +
          'if(inp){ inp.click(); if(!inp.checked){ inp.checked=true; inp.dispatchEvent(new Event("change",{bubbles:true})); } }' +
          'e.click();' +
          'var r=e.getBoundingClientRect();' +
          'return {ok:(inp?inp.checked:false), x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)};}' +
          'return null;})()').catch(function () { return null; });
        let isChecked = (await readAiChecked()) === aiLabel;
        if (!isChecked && aiSel && aiSel.x >= 0) { await this.cdp.click(aiSel.x, aiSel.y); await sleep(500); isChecked = (await readAiChecked()) === aiLabel; }
        if (!isChecked) {
          // 再兜底：直接按文本找「否/是」的父节点点两次
          await this.cdp.eval('(function(lbl){var ns=document.querySelectorAll("*");' +
            'for(var i=0;i<ns.length;i++){var e=ns[i]; if(e.children.length>2) continue;' +
            'if((e.textContent||"").trim()!==lbl) continue; var r=e.getBoundingClientRect(); if(r.width<4) continue;' +
            'e.click(); return true;} return false;})(' + JSON.stringify(aiLabel) + ')').catch(function () { return false; });
          await sleep(500);
          isChecked = (await readAiChecked()) === aiLabel;
        }
        this.emit({ type: isChecked ? 'meta' : 'warn', text: '发布设置：是否使用AI → 「' + aiLabel + '」' + (isChecked ? '已选中' : '没选中，提交会被拦') });
        await sleep(600);
      } else {
        const curAi = await readAiChecked();
        this.emit({ type: 'meta', text: '发布设置：是否使用AI 保持页面默认（' + (curAi || '未选') + '）' });
      }
      // DOM 兜底点击：仿真站/普通 HTML 页面用原生 click 最稳（真实站点仍以指针事件为主）
      const clickDom = async function (label) {
        return await this.cdp.eval('(function(label){' +
          'var ns=document.querySelectorAll("button,a,span,div[role=button],div");' +
          'var best=null, area=1e9;' +
          'for(var i=0;i<ns.length;i++){var e=ns[i];' +
          'var t=(e.textContent||"").replace(/\\s+/g," ").trim(); if(t!==label) continue;' +
          'var r=e.getBoundingClientRect(); if(r.width<4||r.height<4) continue;' +
          'var a=r.width*r.height; if(a<area){area=a;best=e;}}' +
          'if(!best) return false; try{best.click();}catch(e){return false;} return true;})(' +
          JSON.stringify(label) + ')').catch(function () { return false; });
      }.bind(this);

      // 3.2 立即发布（有就选）：先真实点击，选不中再 DOM 点击
      if (await clickReal(null, '立即发布')) { this.emit({ type: 'meta', text: '发布设置：选择「立即发布」' }); await sleep(600); }
      else if (await clickDom('立即发布')) { this.emit({ type: 'meta', text: '发布设置：选择「立即发布」（DOM）' }); await sleep(600); }

      // 3.3 确认提交：arco-modal 的按钮用完整指针事件序列最可靠（坐标点击在弹层里常落空）
      const clickSubmit = async function () {
        return await this.cdp.eval('(function(){' +
          'var bs=document.querySelectorAll("button");' +
          'for(var i=0;i<bs.length;i++){var b=bs[i];' +
          'var bt=(b.textContent||"").replace(/\\s+/g," ").trim();' +
          'if(bt!=="确认提交"&&bt!=="确定"&&bt!=="立即发布"&&bt!=="提交") continue;' +
          'if(b.disabled) continue;' +
          'var r=b.getBoundingClientRect(); if(r.width<10) continue;' +
          'var cx=r.x+r.width/2, cy=r.y+r.height/2;' +
          'var seq=["pointerover","pointerenter","pointermove","pointerdown","mousedown","pointerup","mouseup","click"];' +
          'seq.forEach(function(tp){' +
          '  var ev=(tp.indexOf("pointer")===0)' +
          '    ? new PointerEvent(tp,{bubbles:true,cancelable:true,composed:true,clientX:cx,clientY:cy,pointerId:1,pointerType:"mouse",isPrimary:true,button:0,buttons:1})' +
          '    : new MouseEvent(tp,{bubbles:true,cancelable:true,composed:true,view:window,clientX:cx,clientY:cy,button:0,buttons:1});' +
          '  b.dispatchEvent(ev);});' +
          'return {ok:true,x:Math.round(cx),y:Math.round(cy)};} return {ok:false};})()').catch(function (e) { return { ok: false, err: e.message }; });
      }.bind(this);

      for (let k = 0; k < 3; k++) {
        // 不同站点/版本的最终按钮文案不同：确认提交 / 确定 / 发布 / 提交
        let okClick = await clickSubmit();
        if (!okClick || !okClick.ok) {
          // 回退：点「确定」「发布」「提交」其中一个
          let hitBtn = '';
          const labels = ['确定', '发布', '提交', '确认'];
          for (let bi = 0; bi < labels.length && !hitBtn; bi++) {
            if (await clickReal(null, labels[bi])) hitBtn = labels[bi];
            else if (await clickDom(labels[bi])) hitBtn = labels[bi];
          }
          if (!hitBtn) break;
          this.emit({ type: 'meta', text: '发布设置：点击「' + hitBtn + '」' });
          okClick = { ok: true, x: 0, y: 0 };
        }
        if (okClick.x) this.emit({ type: 'meta', text: '发布设置：点击「确认提交」@' + okClick.x + ',' + okClick.y });
        // 追加：走 webContents 的真实输入通道（CDP 合成事件被站点判定为不可信时，这条更接近真人）
        try {
          const wc3 = this.cdp.wc;
          wc3.sendInputEvent({ type: 'mouseMove', x: okClick.x, y: okClick.y });
          await sleep(90);
          wc3.sendInputEvent({ type: 'mouseDown', x: okClick.x, y: okClick.y, button: 'left', clickCount: 1 });
          await sleep(90);
          wc3.sendInputEvent({ type: 'mouseUp', x: okClick.x, y: okClick.y, button: 'left', clickCount: 1 });
        } catch (e) {}
        await sleep(3000);
        const st = await this.cdp.eval('(function(){var t=document.body?document.body.innerText:"";' +
          'return {editor:/存草稿/.test(t)&&/下一步/.test(t), ok:/发布成功|提交成功|已提交|审核中|成功/.test(t)};})()').catch(function () { return null; });
        if (st && !st.editor) { this.emit({ type: 'meta', text: '已离开编辑页，提交成功' }); break; }
        // 采集页面上的校验提示（toast / 红字）
        const tips = await this.cdp.eval('(function(){var o=[];' +
          'var ns=document.querySelectorAll("[class*=message],[class*=toast],[class*=error],[class*=tip],[class*=warning]");' +
          'for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();' +
          'var t=(e.textContent||"").replace(/\\s+/g," ").trim(); if(!t||t.length>60||r.width<20) continue; o.push(t);} return o;})()').catch(function () { return []; });
        if (tips && tips.length) this.emit({ type: 'warn', text: '发布校验提示：' + tips.join(' / ') });
        const modalAlive = await this.cdp.eval('(function(){var ms=document.querySelectorAll("[class*=modal]");' +
          'for(var i=0;i<ms.length;i++){if((ms[i].textContent||"").indexOf("确认提交")>=0) return true;} return false;})()').catch(function () { return false; });
        this.emit({ type: 'meta', text: '提交弹层' + (modalAlive ? '仍在' : '已关闭') });
        // 可能还有二次确认弹层
        if (await clickReal(null, '确定')) { this.emit({ type: 'meta', text: '二次确认：确定' }); await sleep(2500); }
      }
    }
    // 第四步：兜底确认弹层（有就点）
    const confirm = await clickByText(this.cdp, ['^确定$', '^确认发布$', '^提交$'], { maxLen: 6 }).catch(function () { return ''; });
    if (confirm) { this.emit({ type: 'meta', text: '已确认「' + confirm + '」' }); await sleep(2000); }
    const start = Date.now();
    while (Date.now() - start < (opts.timeout || 30000)) {
      await sleep(700);
      const after = await this.currentWords().catch(() => before);
      const text = await this.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(() => '');
      const urlNow = this.cdp.wc.getURL();
      // 关键：页面静态文案里有「夜间发文会卡在审核中状态」，不能把「审核中」当成功标志。
      const stillEditor = /存草稿/.test(String(text)) && /下一步/.test(String(text));
      const toast = await this.cdp.eval('(function(){var o=[];' +
        'var ns=document.querySelectorAll("[class*=message],[class*=toast],[class*=notification],[class*=notice],[class*=result]");' +
        'for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();' +
        'var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
        'if(!t||t.length>60||r.width<40) continue; o.push(t);} return o;})()').catch(function () { return []; });
      const toastHit = (toast || []).filter(function (t) { return /发布成功|提交成功|已提交|提交审核成功/.test(t); })[0];
      const errHit = String(text).match(/(只支持阿拉伯数字|不能为空|字数不足|请填写作品|发布失败|提交失败)/);
      if (errHit) return { ok: false, clicked: clicked, reason: '页面提示：' + errHit[0] };
      if (toastHit) { this.emit({ type: 'meta', text: '发布提示：' + toastHit }); return { ok: true, mode: 'toast' }; }
      if (urlNow !== urlBefore && /chapter-manage|book-manage/.test(urlNow) && !stillEditor) return { ok: true, mode: 'nav' };
      if (!stillEditor) return { ok: true, mode: 'left-editor' };
      if (before > 50 && after < Math.max(5, before * 0.2)) return { ok: true, mode: 'cleared' };
    }
    return { ok: false, clicked: clicked, reason: '未检测到发布成功的页面反馈' };
  }

  /**
   * 失败留证：把当前页面结构（字段/按钮/可见文本）导出成 JSON，
   * 与失败截图放在一起，方便事后定位是哪一步、哪个控件出了问题。
   */
  async dumpPage(dir, name) {
    try {
      const fs = require('fs');
      const path = require('path');
      const { DUMP_SCRIPT } = require('../debug/dump.js');
      const data = await this.cdp.eval(DUMP_SCRIPT).catch(function () { return null; });
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, name + '.json');
      const payload = {
        at: new Date().toISOString(),
        url: this.cdp.wc.getURL(),
        title: this.cdp.wc.getTitle(),
        dump: data,
      };
      fs.writeFileSync(file, JSON.stringify(payload, null, 2));
      return file;
    } catch (e) {
      return null;
    }
  }

  async takeScreenshot(dir, name) {
    const fs = require('fs');
    const path = require('path');
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}
    const file = path.join(dir, name + '.png');
    // ① 先试 CDP 截图（快、不闪）
    try {
      const buf = await this.cdp.screenshot();
      if (buf && buf.length > 100) { fs.writeFileSync(file, buf); return file; }
    } catch (e) { /* 继续用 Fallback */ }
    // ② 兜底：直接让 webContents 截图（真实站点上 CDP 偶尔拿不到当前帧）
    try {
      const img = await this.cdp.wc.capturePage();
      const png = img.toPNG();
      if (png && png.length > 100) { fs.writeFileSync(file, png); return file; }
    } catch (e) { /* ignore */ }
    return null;
  }
}

module.exports = { SiteDriver };
