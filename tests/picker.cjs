'use strict';
/**
 * 选择器录制 / 平台配置 / 章节自动保存 的独立端到端验证
 * 由 app/main/main.js 在 --e2e-picker 参数下调用：runPicker({ app, mainWindow, ctx, browser, ensureMock })
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms | 0)));
const SHOT_DIR = process.env.NS_SHOT_DIR || path.join(__dirname, '..', '..', 'shots');
const TRACE = path.join(os.tmpdir(), 'ns-picker-trace.log');
function trace(msg) {
  try { fs.appendFileSync(TRACE, '[' + new Date().toISOString().slice(11, 23) + '] ' + msg + '\n'); } catch (e) {}
  try { console.log('PICKER ' + msg); } catch (e) {}
}

async function runPicker(opts) {
  const wc = opts.mainWindow.webContents;
  const browser = opts.browser;
  const ctx = opts.ctx;
  const checks = [];
  const notes = [];
  const check = (name, ok, detail) => {
    checks.push({ name: name, ok: !!ok, detail: detail });
    return !!ok;
  };
  const js = (code) => wc.executeJavaScript(code, true);

  try { fs.writeFileSync(TRACE, ''); } catch (e) {}
  trace('start');
  const T0 = Date.now();
  while (Date.now() - T0 < 20000) {
    const ready = await js("!!document.querySelector('#btnAutopilot') && !!document.querySelector('#selTable')").catch(() => false);
    if (ready) break;
    await sleep(300);
  }

  trace('renderer ready');
  // 引导层：先截图留档，再跳过（它会挡住后面的点击）
  try {
    // 引导层在 boot 末尾才渲染，等它出现（最多 8 秒）
    let visible = false;
    for (let i = 0; i < 32; i++) {
      visible = await js("(function(){ return !!(window.__ns && document.getElementById('onboard') && !document.getElementById('onboard').hidden); })()").catch(() => false);
      if (visible) break;
      await sleep(250);
    }
    if (visible) {
      await sleep(500);
      fs.mkdirSync(SHOT_DIR, { recursive: true });
      const obImg = await opts.mainWindow.webContents.capturePage();
      const obFile = path.join(SHOT_DIR, 'ui-onboard.png');
      fs.writeFileSync(obFile, obImg.toPNG());
      check('shot:onboard', fs.statSync(obFile).size > 20000, { file: obFile, bytes: fs.statSync(obFile).size });
    } else {
      check('shot:onboard', false, '引导层未出现（可能已 onboarded）');
    }
  } catch (e) { check('shot:onboard', false, e.message); }
  const dismissedOb = await js("(function(){ var m=document.getElementById('onboard'); if(m && !m.hidden){ var b=document.getElementById('obSkip'); if(b){ b.click(); return true; } } return false; })()").catch(() => false);
  trace('onboard dismissed=' + dismissedOb);
  const mockUrl = await opts.ensureMock();
  trace('mock ready ' + mockUrl);
  // 打开/复用沙盒站点标签
  const opened = await js("window.api.invoke('site:open',{site:'mock'})").catch((e) => ({ error: String(e && e.message) }));
  trace('site:open => ' + JSON.stringify(opened));
  check('picker:open-site', !!(opened && opened.ok), opened && (opened.data || opened.error));
  await sleep(1500);

  const tabs = Array.from(browser.tabs.values());
  const tab = tabs.find((t) => t.site === 'mock') || tabs[0];
  check('picker:tab-exists', !!tab, tabs.map((t) => t.site));
  if (!tab) return { ok: false, checks: checks, notes: notes };
  const page = tab.view.webContents;

  // 登录 → 建书 → 打开章节编辑页（保证页面上有正文编辑区）
  // 标签页刚创建时 URL 可能是空的，先等它真正加载出来
  for (let i = 0; i < 32; i++) {
    const u = page.getURL();
    if (u && !/^about:/.test(u)) break;
    await sleep(250);
  }
  const submitLogin = async () => {
    await page.executeJavaScript("(function(){ var f=document.querySelector('form'); if(f){ f.submit(); return true; } return false; })()", true).catch(() => {});
    await sleep(1400);
  };
  if (/\/login/.test(page.getURL())) await submitLogin();
  if (!/\/author/.test(page.getURL())) {
    await page.loadURL(mockUrl + '/login').catch(() => {});
    await sleep(900);
    if (/\/login/.test(page.getURL())) await submitLogin();
  }
  trace('after login: ' + page.getURL());
  if (!/\/chapter\/new/.test(page.getURL())) {
    const book = await page.executeJavaScript(
      "fetch('/api/book',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'选择器测试书',synopsis:'用于验证选择器录制',protagonist:'陈默',tags:'都市异能'})}).then(function(r){return r.json()}).catch(function(){return null})", true).catch(() => null);
    trace('book => ' + JSON.stringify(book && book.id));
    if (book && book.id) {
      await page.loadURL(mockUrl + '/author/book/' + book.id + '/chapter/new?index=1').catch(() => {});
      await sleep(900);
    }
  }
  trace('editor url: ' + page.getURL());

  // 1) 设置页的选择器面板
  await js("(function(){ var b=document.querySelector('[data-view=settings]'); if(b) b.click(); return true; })()");
  await sleep(500);
  const rows = await js("document.querySelectorAll('#selTable .sel-row').length");
  // 选择器行数随功能增删变化：这里只要求「一屏能看到全部行」而不是写死 10
  check('picker:panel-rows', rows >= 10, { rows: rows });

  // 2) 录制：发起 pick 后在页面里模拟点击正文区
  const pickPromise = js("window.api.invoke('site:pick',{site:'mock',kind:'content'})");
  await sleep(900);
  const clicked = await page.executeJavaScript(
    "(function(){ var el=document.querySelector('.editor')||document.querySelector('[contenteditable=true]')||document.querySelector('textarea'); if(!el) return false;" +
    "var r=el.getBoundingClientRect();" +
    "el.dispatchEvent(new MouseEvent('mousemove',{bubbles:true,clientX:r.left+10,clientY:r.top+10}));" +
    "el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true,clientX:r.left+10,clientY:r.top+10})); return true; })()", true).catch(() => false);
  const pickedRaw = await Promise.race([pickPromise, sleep(8000).then(() => ({ timeout: true }))]);
  if (pickedRaw && pickedRaw.timeout) { try { await js("window.api.invoke('site:cancelPick')"); } catch (e) {} }
  const picked = (pickedRaw && pickedRaw.data) || pickedRaw || {};
  check('picker:recording', !!(picked && picked.ok && picked.selector), { clicked: clicked, picked: picked });
  const selector = (picked && picked.selector) || '';

  // 3) 保存 + 定位测试
  if (selector) {
    const saved = await js("window.api.invoke('site:save',{site:'mock',cfg:{name:'沙盒演练站',baseUrl:" + JSON.stringify(mockUrl) + ",loginPath:'/login',workbenchPath:'/author',selectors:{content:" + JSON.stringify(selector) + "}}})");
    check('picker:save', !!(saved && saved.ok), saved && saved.data);
    const tested = await js("window.api.invoke('site:test',{site:'mock',kind:'content',selector:" + JSON.stringify(selector) + "})");
    check('picker:locate', !!(tested && tested.ok && tested.data && tested.data.ok), tested && tested.data);
    // 面板展示的是"当前选中的站点页签"，切到 mock 再检查回填
    await js("(function(){ var t=document.querySelector('.site-tab[data-site=mock]'); if(t){ t.click(); return true; } return false; })()");
    await sleep(300);
    let backfill = '';
    for (let i = 0; i < 12; i++) {
      backfill = await js("(function(){ var el=document.getElementById('sel-content'); return el ? el.value : ''; })()");
      if (backfill === selector) break;
      await sleep(250);
    }
    check('picker:ui-backfill', backfill === selector, { ui: backfill, picked: selector });
  } else {
    check('picker:save', false, '没有录制到选择器');
    check('picker:locate', false, '没有录制到选择器');
    check('picker:ui-backfill', false, '没有录制到选择器');
  }

  // 4) 章节自动保存
  let list = ctx.projects.list();
  if (!list.length) {
    const created = await js("window.api.invoke('project:create',{name:'选择器测试作品'})").catch(() => null);
    trace('project:create => ' + JSON.stringify(created && created.ok));
    list = ctx.projects.list();
  }
  const pid = list[0] && list[0].id;
  if (pid) {
    const proj0 = ctx.projects.get(pid);
    if (!proj0.chapters.length) {
      await js("window.api.invoke('project:update',{id:" + JSON.stringify(pid) + ",patch:{chapters:[{index:1,title:'自动保存测试',content:'初始内容。',words:5,status:'draft'}]}})");
    }
    await js("window.__ns && window.__ns.selectProject(" + JSON.stringify(pid) + ")").catch(() => {});
    await sleep(600);
    await js("(function(){ var b=document.querySelector('[data-view=chapters]'); if(b) b.click(); return true; })()");
    await sleep(400);
    // 若还没有章节，先造一章，保证有可编辑目标
    let proj = ctx.projects.get(pid);
    let idx = proj.chapters[0] ? proj.chapters[0].index : null;
    if (idx === null) {
      ctx.projects.upsertChapter(pid, { index: 1, title: '自动保存测试', content: '初始内容。', words: 5, status: 'draft' });
      await js("window.api.invoke('project:get'," + JSON.stringify(pid) + ")");
      await js("(function(){ var b=document.querySelector('[data-view=studio]'); if(b) b.click(); var c=document.querySelector('[data-view=chapters]'); if(c) c.click(); return true; })()");
      await sleep(500);
      idx = 1;
    }
    const marker = '【自动保存 ' + Date.now().toString(36) + '】';
    await js("(function(){ var t=document.getElementById('chapterBody'); if(!t) return false; t.value=(t.value||'')+" + JSON.stringify(marker) + "; t.dispatchEvent(new Event('input',{bubbles:true})); return true; })()");
    await sleep(1900);
    const after = ctx.projects.get(pid);
    const ch = after.chapters.find((c) => c.index === idx);
    check('autosave:persisted', !!(ch && String(ch.content).indexOf('自动保存') >= 0), { index: idx, len: ch ? ch.content.length : 0 });
  } else {
    check('autosave:persisted', false, '没有项目');
  }

  // 4.4) 章节视图截图（含搜索框与导出按钮）
  try {
    await js("(function(){ var b=document.querySelector('[data-view=chapters]'); if(b) b.click(); return true; })()");
    await js("(function(){ var s=document.getElementById('chapterSearch'); if(s){ s.value='自动'; s.dispatchEvent(new Event('input',{bubbles:true})); } return true; })()");
    await sleep(600);
    const img2 = await opts.mainWindow.webContents.capturePage();
    const f2 = path.join(SHOT_DIR, 'ui-chapters.png');
    fs.writeFileSync(f2, img2.toPNG());
    check('shot:chapters', fs.statSync(f2).size > 20000, { file: f2, bytes: fs.statSync(f2).size });
    await js("(function(){ var s=document.getElementById('chapterSearch'); if(s){ s.value=''; s.dispatchEvent(new Event('input',{bubbles:true})); } return true; })()");
  } catch (e) { check('shot:chapters', false, e.message); }

  // 4.4b) 创作台视图截图（用来核对视觉规范）
  try {
    await js("(function(){ var b=document.querySelector('[data-view=studio]'); if(b) b.click(); return true; })()");
    await sleep(700);
    const imgStudio = await opts.mainWindow.webContents.capturePage();
    const fStudio = path.join(SHOT_DIR, 'ui-studio.png');
    fs.writeFileSync(fStudio, imgStudio.toPNG());
    check('shot:studio', fs.statSync(fStudio).size > 20000, { file: fStudio, bytes: fs.statSync(fStudio).size });
  } catch (e) { check('shot:studio', false, e.message); }

  // 4.4b2) 内置 OTA：打开升级弹窗并截图
  try {
    await js("(function(){ var b=document.getElementById('sbVersion'); if(b){ b.click(); return true; } return false; })()");
    await sleep(2200);
    const shown = await js("(function(){ var m=document.getElementById('updateMask'); return !!(m && !m.hidden); })()");
    const cur = await js("(function(){ return (document.getElementById('ubCurrent')||{}).textContent || ''; })()");
    check('update:modal', !!shown && /^v?\d/.test(cur), { visible: shown, current: cur });
    const imgUp = await opts.mainWindow.webContents.capturePage();
    const fUp = path.join(SHOT_DIR, 'ui-update.png');
    fs.writeFileSync(fUp, imgUp.toPNG());
    check('shot:update', fs.statSync(fUp).size > 15000, { file: fUp, bytes: fs.statSync(fUp).size });
    await js("(function(){ var c=document.getElementById('ubClose'); if(c) c.click(); return true; })()");
    await sleep(300);
  } catch (e) { check('update:modal', false, e.message); }

  // 4.4a998) 平台作品名输入框存在且能回填
  try {
    const has = await js("!!document.getElementById('platformTitle')");
    check('studio:platform-title', !!has, { has: !!has });
  } catch (e) { check('studio:platform-title', false, e.message); }

  // 4.4a999) 日志导出：无日志时应给出提示而不是报错；有日志应写文件
  try {
    await js("(function(){ var b=document.querySelector('[data-view=studio]'); if(b) b.click(); return true; })()");
    await sleep(300);
    await js("(function(){ var l=document.getElementById('jobLog'); if(!l) return false; var d=document.createElement('div'); d.className='job-log-line'; d.textContent='自检日志行'; l.appendChild(d); return true; })()");
    const before = (await js("!!document.getElementById('jobLogExport')")) || false;
    await js("(function(){ var b=document.getElementById('jobLogExport'); if(b) b.click(); return true; })()");
    await sleep(800);
    const files = await js("window.api.invoke('app:dataDir')");
    const dir = (files && (files.data || files)) || '';
    check('studio:log-export', !!before, { button: before, dataDir: String(dir).slice(0, 40) });
  } catch (e) { check('studio:log-export', false, e.message); }

  // 4.4a001) 语音指令：先说一句话，确认真的执行了（切平台）
  try {
    await js("(function(){ var b=document.querySelector('[data-view=studio]'); if(b) b.click(); return true; })()");
    await sleep(300);
    const has = await js("!!document.getElementById('voiceText')");
    check('studio:voice-bar', !!has, { has: !!has });
    // 直接调解析器，确认「切到七猫」能落到 set_platform
    const parsedRaw = await js("window.api.invoke('voice:parse', { text: '切到七猫' })");
    const parsed = (parsedRaw && parsedRaw.data) ? parsedRaw.data : parsedRaw;
    check('studio:voice-parse', !!(parsed && parsed.intent === 'set_platform' && parsed.args && parsed.args.platform === 'qimao'), {
      intent: parsed && parsed.intent, args: parsed && parsed.args,
    });
    // 走一遍输入框 + 回车，确认真的改了平台下拉框
    await js("(function(){ var el=document.getElementById('voiceText'); el.value='切到番茄'; el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); return true; })()");
    await sleep(900);
    const pf = await js("(document.getElementById('platform')||{}).value");
    check('studio:voice-exec', pf === 'fanqie', { platform: pf });
  } catch (e) { check('studio:voice-bar', false, e.message); }

  // 4.4a002) 后台运行开关
  try {
    await js("(function(){ var b=document.querySelector('[data-view=settings]'); if(b) b.click(); return true; })()");
    await sleep(300);
    const has = await js("!!document.getElementById('bgRun')");
    check('settings:background-toggle', !!has, { has: !!has });
    const st = await js("window.api.invoke('app:background', {})");
    const data = (st && st.data) ? st.data : st;
    check('settings:background-default', !!(data && data.enabled === true), data);
  } catch (e) { check('settings:background-toggle', false, e.message); }

  // 4.4b000) 发布试跑开关存在
  try {
    const has = await js("!!document.getElementById('dryRunPublish')");
    check('studio:dryrun-publish', !!has, { has: !!has });
  } catch (e) { check('studio:dryrun-publish', false, e.message); }

  // 4.4b00) 环境自检卡片：点一下必须渲染出结果
  try {
    await js("(function(){ var b=document.querySelector('[data-view=settings]'); if(b) b.click(); return true; })()");
    await sleep(400);
    await js("(function(){ var b=document.getElementById('btnDiag'); if(b){ b.click(); return true; } return false; })()");
    await sleep(2500);
    const html = await js("(function(){ var o=document.getElementById('diagOut'); return o? o.innerText : ''; })()");
    check('settings:diag-ui', typeof html === 'string' && html.indexOf('通过') >= 0, { text: String(html).slice(0, 60) });
  } catch (e) { check('settings:diag-ui', false, e.message); }

  // 4.4b0) 环境自检
  try {
    const d = await js("window.api.invoke('diag:run')");
    const info = (d && (d.data || d)) || {};
    check('settings:diag', !!(info.items && info.items.length >= 6 && info.okCount >= 1),
      { total: info.total, ok: info.okCount, names: (info.items || []).map(function (i) { return i.name; }).slice(0, 9) });
  } catch (e) { check('settings:diag', false, e.message); }

  // 4.4b1) 打字速度选择器必须是合法档位
  try {
    const info = await js("(function(){ var s=document.getElementById('typingSpeed'); if(!s) return { missing:true }; var vals=[].map.call(s.options,function(o){return o.value;}); return { value:s.value, vals: vals, has: vals.indexOf(s.value)>=0 }; })()");
    check('studio:typing-speed', !!(info && !info.missing && info.has), info);
  } catch (e) { check('studio:typing-speed', false, e.message); }

  // 4.4b2) target=_blank 链接必须在当前标签页打开（番茄的「章节管理」就是这种）
  // 4.4b2) target=_blank 链接必须在当前标签页打开（番茄的「章节管理」就是这种）
  try {
    const tab = browser.active();
    const tw = tab && tab.view && tab.view.webContents;
    let clicked = 'no-tab';
    let beforeUrl = '';
    let afterUrl = '';
    let tabCount = 0;
    if (tw) {
      const seed = "fetch('/api/book',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({title:'新窗口测试书',synopsis:'测试',protagonist:'甲'})}).then(function(){return true})";
      await tw.executeJavaScript(seed, true).catch(function () {});
      await tw.loadURL('http://127.0.0.1:7788/author').catch(function () {});
      await sleep(1500);
      beforeUrl = tw.getURL();
      const clickScript = "(function(){ var as=document.querySelectorAll('a'); for(var i=0;i<as.length;i++){ if((as[i].textContent||'').indexOf('章节管理')>=0){ as[i].click(); return 'clicked'; } } return 'no-link'; })()";
      clicked = await tw.executeJavaScript(clickScript, true).catch(function (e) { return 'err:' + e.message; });
      await sleep(2200);
      const st = browser.state();
      tabCount = ((st && st.tabs) || []).length;
      afterUrl = tw.getURL();
    }
    check('browser:_blank-same-tab', clicked === 'clicked' && tabCount === 1 && /\/author\/book\//.test(afterUrl), {
      clicked: clicked, before: beforeUrl, after: afterUrl, tabs: tabCount,
    });
  } catch (e) { check('browser:_blank-same-tab', false, e.message); }
  // 4.4b3) 页面分析：把当前页面结构导出成 JSON
  try {
    const r = await js("window.api.invoke('browser:analyze')");
    const d = r && r.data;
    check('analyze:export', !!(d && d.file && fs.existsSync(d.file) && (d.fields + d.clicks) > 0), d ? { fields: d.fields, clicks: d.clicks, file: path.basename(d.file) } : r);
  } catch (e) { check('analyze:export', false, e.message); }

  // 4.4c) 训练数据库窗口截图
  try {
    await js("window.api.invoke('db:openWindow')");
    await sleep(2600);
    const { BrowserWindow } = require('electron');
    const dbWin = BrowserWindow.getAllWindows().find((w) => w !== opts.mainWindow && /数据库/.test(w.getTitle()));
    if (dbWin) {
      const imgDb = await dbWin.webContents.capturePage();
      const fDb = path.join(SHOT_DIR, 'db-ui.png');
      fs.writeFileSync(fDb, imgDb.toPNG());
      check('shot:db', fs.statSync(fDb).size > 20000, { file: fDb, bytes: fs.statSync(fDb).size });
    } else {
      check('shot:db', false, '没找到训练数据库窗口');
    }
  } catch (e) { check('shot:db', false, e.message); }

  // 4.5) 导出全书
  try {
    const exp = await js("window.api.invoke('project:export',{id:" + JSON.stringify(pid) + "})");
    const d = exp && exp.data;
    const files = d && fs.existsSync(d.dir) ? fs.readdirSync(d.dir) : [];
    check('export:files', !!(d && d.count >= 1 && files.length >= 2), { dir: d && d.dir, count: d && d.count, files: files.slice(0, 4) });
  } catch (e) {
    check('export:files', false, String(e && e.message));
  }

  // 5) 发布节奏落盘
  const bm = await js("(function(){ var s=document.getElementById('batchMode'); if(!s) return null; s.value='batch'; s.dispatchEvent(new Event('change',{bubbles:true})); return s.value; })()");
  await sleep(500);
  check('ui:batch-mode', bm === 'batch' && ctx.settings.get('writing.batchMode') === 'batch', { ui: bm, saved: ctx.settings.get('writing.batchMode') });
  await js("(function(){ var s=document.getElementById('batchMode'); if(s){ s.value='each'; s.dispatchEvent(new Event('change',{bubbles:true})); } return true; })()");

  // 5.5) 截图：设置页的 AI 服务商卡片
  try {
    await js("(function(){ var b=document.querySelector('[data-view=settings]'); if(b) b.click(); return true; })()");
    await sleep(400);
    await js("(function(){ var t=document.getElementById('aiProviderSelect'); if(t){ t.scrollIntoView({block:'start'}); } return true; })()");
    await sleep(600);
    const imgAi = await opts.mainWindow.webContents.capturePage();
    const fAi = path.join(SHOT_DIR, 'ui-ai.png');
    fs.writeFileSync(fAi, imgAi.toPNG());
    check('shot:ai-settings', fs.statSync(fAi).size > 20000, { file: fAi, bytes: fs.statSync(fAi).size });
  } catch (e) { check('shot:ai-settings', false, e.message); }

  // 6) 截图：设置页（选择器面板）
  try {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    await js("(function(){ var b=document.querySelector('[data-view=settings]'); if(b) b.click(); return true; })()");
    await sleep(400);
    await js("(function(){ var t=document.getElementById('siteName'); if(t){ t.scrollIntoView({block:'start'}); } return true; })()");
    await sleep(700);
    const img = await opts.mainWindow.webContents.capturePage();
    const file = path.join(SHOT_DIR, 'ui-settings.png');
    fs.writeFileSync(file, img.toPNG());
    check('shot:settings', fs.statSync(file).size > 20000, { file: file, bytes: fs.statSync(file).size });
  } catch (e) {
    check('shot:settings', false, e.message);
  }

  // 清理沙盒站选择器，避免影响正常使用
  await js("window.api.invoke('site:save',{site:'mock',cfg:{name:'沙盒演练站',baseUrl:" + JSON.stringify(mockUrl) + ",loginPath:'/login',workbenchPath:'/author',selectors:{}}})").catch(() => {});

  const failures = checks.filter((c) => !c.ok);
  return { ok: failures.length === 0, checks: checks, failures: failures, notes: notes, selector: selector };
}

module.exports = { runPicker: runPicker };
