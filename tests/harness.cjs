'use strict';
/**
 * NovelStudio 端到端测试 harness
 * 由 app/main/main.js 在 --e2e 参数下调用：
 *   runE2E({ app, mainWindow, ctx, getMock, browser, ensureMock })
 *
 * 覆盖链路：渲染层启动 → 调快参数 → 真实 UI 新建作品 → 创作台参数 →
 *           打开沙盒站点并登录 → 自动创作 + 上架（内置浏览器 + CDP 真人打字）→
 *           沙盒站点数据断言 + 项目章节状态 → 左侧 6 个视图切换 → 训练数据库窗口导入/检索 →
 *           多分辨率截图（主窗口 3 张 + 训练库 1 张）
 *
 * 运行（源码目录需先 robocopy 同步到本地构建目录）：
 *   $env:NS_DATA_DIR='C:\Users\<user>\AppData\Local\Temp\nsdata-e2e'
 *   Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue   # DSH 默认注入，会让 electron 退化成纯 node
 *   & '<build>\node_modules\electron\dist\electron.exe' '<build>\app' --e2e
 * 可选环境变量：NS_SHOT_DIR（截图目录）、NS_E2E_JOB_TIMEOUT（任务超时，默认 420000ms）
 */
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, nativeImage } = require('electron');

const BUILD_ROOT = path.join(__dirname, '..');                       // <build>/app
const SHOT_DIR = process.env.NS_SHOT_DIR || path.join(BUILD_ROOT, '..', 'shots');
const T0 = Date.now();

const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms | 0)));
const now = () => Date.now() - T0;

const SAMPLE_TXT = [
  '第一章 夜航灯塔',
  '深夜的都市像一台过热的服务器。陈朝从地铁口出来，风把外卖盒吹到脚边。',
  '公司楼下的咖啡店还亮着灯，总裁办公室的窗是整层唯一没关的。',
  '他抬头看了一眼远处的灯塔，灯塔的光在海雾里转了半圈，又转回来。',
  '灯塔下面停着一辆黑色轿车，客户名单就压在副驾驶的手套箱里。',
  '“灯塔几点熄灯？”他问。没人回答。他把银行卡塞回口袋，走进了出租屋的楼道。',
  '灯塔的光第三次扫过来时，他终于看清了合同末尾那枚缺失的印章。',
].join('\n\n');

/* ------------------------------------------------------------------ */
/* 图像工具：把 WebContentsView（内置浏览器）叠加回主窗口截图           */
/* ------------------------------------------------------------------ */
function toBitmapInfo(img) {
  const size = img.getSize();
  const buf = img.toBitmap();
  const px = size.width * size.height * 4;
  const scale = px > 0 ? Math.sqrt(buf.length / px) : 1;
  return { buf: buf, w: Math.round(size.width * scale), h: Math.round(size.height * scale), dipW: size.width, dipH: size.height };
}

function pasteRegion(dst, src, region) {
  for (let y = 0; y < region.h; y++) {
    const dy = region.y + y;
    if (dy < 0 || dy >= dst.h) continue;
    const sy = Math.min(src.h - 1, Math.floor((y * src.h) / Math.max(1, region.h)));
    for (let x = 0; x < region.w; x++) {
      const dx = region.x + x;
      if (dx < 0 || dx >= dst.w) continue;
      const sx = Math.min(src.w - 1, Math.floor((x * src.w) / Math.max(1, region.w)));
      const si = (sy * src.w + sx) * 4;
      const di = (dy * dst.w + dx) * 4;
      dst.buf[di] = src.buf[si];
      dst.buf[di + 1] = src.buf[si + 1];
      dst.buf[di + 2] = src.buf[si + 2];
      dst.buf[di + 3] = 255;
    }
  }
}

function bitmapStats(buf) {
  let sum = 0, sum2 = 0, n = 0;
  for (let i = 0; i + 3 < buf.length; i += 16) {
    const px = (buf[i] + buf[i + 1] + buf[i + 2]) / 3;
    sum += px; sum2 += px * px; n++;
  }
  const mean = n ? sum / n : 0;
  const std = n ? Math.sqrt(Math.max(0, sum2 / n - mean * mean)) : 0;
  return { mean: mean, std: std };
}

/* ------------------------------------------------------------------ */
async function runE2E(opts) {
  const mainWindow = opts.mainWindow;
  const ctx = opts.ctx;
  const browser = opts.browser;
  const getMock = opts.getMock || (() => null);
  const ensureMock = opts.ensureMock;
  const wc = mainWindow.webContents;
  // 引导层会挡住点击，端到端里先跳过（等价于用户点「跳过引导」）
  // 引导层在 boot 结束时才出现，可能比首帧晚几百毫秒：先等 boot 完成（window.__ns 挂载），
  // 再重试若干次把引导关掉，避免它盖住后续点击。
  const dismissOnboard = async () => {
    for (let i = 0; i < 40; i++) {
      const r = await wc.executeJavaScript("(function(){ var ns = !!window.__ns; var m=document.getElementById('onboard'); var vis = !!(m && !m.hidden); if(!ns && !vis) return 'waiting'; if(vis){ var b=document.getElementById('obSkip'); if(b){ b.click(); return 'skipped'; } } return 'none'; })()", true).catch(() => 'waiting');
      if (r === 'skipped' || r === 'none') {
        if (r === 'skipped') return 'skipped';
        await sleep(200);
        const again = await wc.executeJavaScript("(function(){ var m=document.getElementById('onboard'); return !!(m && !m.hidden); })()", true).catch(() => false);
        if (!again) return 'none';
      }
      await sleep(200);
    }
    return 'timeout';
  };

  const checks = [];
  const failures = [];
  const phases = [];
  const consoleErrors = [];
  const shots = [];
  const jobStages = [];
  const notes = [];

  const check = (name, ok, detail) => {
    const rec = { name: name, ok: !!ok };
    if (detail !== undefined) rec.detail = detail;
    checks.push(rec);
    if (!ok) failures.push({ name: name, detail: detail === undefined ? null : detail });
    return !!ok;
  };

  const watchConsole = (target, tag) => {
    try {
      target.on('console-message', function (ev, level, message, line, sourceId) {
        let lv = level, msg = message, ln = line, src = sourceId;
        if (level && typeof level === 'object') {                     // 新版本签名 (event, details)
          lv = level.level; msg = level.message; ln = level.lineNumber; src = level.sourceId;
        }
        const isErr = lv === 3 || lv === 'error' || lv === 2 && false;
        if (!isErr) return;
        consoleErrors.push({ from: tag, level: String(lv), message: String(msg || '').slice(0, 400), source: String(src || '').split(/[\\/]/).pop(), line: ln });
      });
      target.on('did-fail-load', function (ev, code, desc, url) {
        if (code === -3) return;                                      // 主动取消的导航
        consoleErrors.push({ from: tag, level: 'load-fail', message: String(desc || '') + ' ' + String(code || '') + ' ' + String(url || '') });
      });
      target.on('render-process-gone', function () {
        consoleErrors.push({ from: tag, level: 'gone', message: 'render-process-gone' });
      });
      target.on('preload-error', function (ev, p, err) {
        consoleErrors.push({ from: tag, level: 'preload', message: String(err && err.message || err) });
      });
    } catch (e) { /* ignore */ }
  };
  watchConsole(wc, 'main');

  /* ---------------- 渲染层交互工具 ---------------- */
  const js = (expr) => wc.executeJavaScript(expr, true);
  const selJs = (s) => 'document.querySelector(' + JSON.stringify(s) + ')';

  async function rectOfExpr(expr) {
    return js('(function(){ var el = ' + expr + '; if (!el) return null; if (el.scrollIntoView) el.scrollIntoView({ block: "center" }); var r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, vh: window.innerHeight }; })()');
  }

  async function clickExpr(expr, label) {
    const r = await rectOfExpr(expr);
    if (!r || r.w < 2 || r.h < 2) throw new Error('元素不可点击：' + label + (r ? '（' + Math.round(r.w) + 'x' + Math.round(r.h) + '）' : '（不存在）'));
    const x = Math.round(r.x), y = Math.round(r.y);
    await sleep(30);
    wc.sendInputEvent({ type: 'mouseMove', x: x, y: y });
    await sleep(25);
    wc.sendInputEvent({ type: 'mouseDown', x: x, y: y, button: 'left', clickCount: 1 });
    await sleep(45);
    wc.sendInputEvent({ type: 'mouseUp', x: x, y: y, button: 'left', clickCount: 1 });
    await sleep(80);
    return { x: x, y: y };
  }
  const click = (selector, label) => clickExpr(selJs(selector), label || selector);

  async function setValue(selector, value, events) {
    const evts = events || ['input', 'change'];
    const body = '(function(){ var el = ' + selJs(selector) + '; if (!el) return "missing"; el.focus(); el.value = ' + JSON.stringify(String(value)) + ';' +
      evts.map((e) => ' el.dispatchEvent(new Event(' + JSON.stringify(e) + ', { bubbles: true }));').join('') +
      ' return el.value; })()';
    const out = await js(body);
    if (out !== String(value)) throw new Error('写入失败：' + selector + ' -> ' + out);
    return out;
  }

  async function textOf(selector) {
    return js('(function(){ var el = ' + selJs(selector) + '; return el ? String(el.innerText || el.textContent || "").trim() : ""; })()');
  }

  async function waitUntil(fn, timeout, desc) {
    const start = Date.now();
    let lastErr = null;
    while (Date.now() - start < (timeout || 15000)) {
      try { if (await fn()) return true; } catch (e) { lastErr = e; }
      await sleep(250);
    }
    throw new Error('等待超时：' + (desc || '条件未满足') + (lastErr ? '（最后错误：' + lastErr.message + '）' : ''));
  }

  async function api(channel, payload) {
    const res = await js('window.api.invoke(' + JSON.stringify(channel) + ',' + JSON.stringify(payload === undefined ? null : payload) + ')');
    if (!res || res.ok === false) throw new Error(channel + ' 调用失败：' + ((res && res.error) || '未知错误'));
    return res.data;
  }

  // 让看门狗能读到「跑到哪一步」：卡死时不留白
  global.__nsE2EState = function () {
    return {
      phases: phases.map(function (p) { return { name: p.name, ok: p.ok, ms: p.ms, error: p.error || null }; }),
      running: (phases.running || null),
      failures: failures.slice(0, 6),
    };
  };
  const phase = async (name, fn) => {
    const t = Date.now();
    phases.running = name;
    global.__nsE2EState = function () {
      return {
        phases: phases.map(function (p) { return { name: p.name, ok: p.ok, ms: p.ms, error: p.error || null }; }),
        running: name,
        failures: failures.slice(0, 6),
      };
    };
    try {
      const data = await fn();
      phases.push({ name: name, ok: true, ms: Date.now() - t, data: data === undefined ? null : data });
      return data;
    } catch (e) {
      phases.push({ name: name, ok: false, ms: Date.now() - t, error: e.message });
      failures.push({ name: 'phase:' + name, detail: e.message });
      return undefined;
    }
  };

  /* ---------------- 0. 沙盒站点就绪 + 归零 ---------------- */
  let mockUrl = '';
  await phase('mock:ready', async () => {
    let host = getMock();
    if (!host || !host.server) {
      notes.push('沙盒站点未监听，改用 7799 端口重试');
      ctx.settings.patch({ sites: { mock: { port: 7799 } } });
      mockUrl = await ensureMock();
      host = getMock();
    } else {
      mockUrl = host.url();
    }
    if (host) { try { host.reset(); } catch (e) { notes.push('mock reset 失败：' + e.message); } }
    check('mock:server', !!mockUrl, mockUrl);
    return mockUrl;
  });

  /* ---------------- 1. 等待渲染层启动 ---------------- */
  await phase('ui:boot', async () => {
    await waitUntil(async () => js('(function(){ var b = document.getElementById("btnAutopilot"); var e = document.getElementById("engineBadge"); return !!(b && e && String(e.textContent || "").trim().length > 0); })()'), 30000, '#btnAutopilot / #engineBadge');
    const dismissed = await dismissOnboard();
    const badge = await textOf('#engineBadge');
    check('ui:boot', !!badge, { engineBadge: badge, project: await textOf('#projectName'), onboard: dismissed });
    return { engineBadge: badge, onboard: dismissed };
  });

  /* ---------------- 2. 调快参数 ---------------- */
  await phase('settings:fast', async () => {
    const s = await api('settings:set', {
      typing: { speed: 22, baseDelayMs: 12, jitterMs: 6, punctuationPauseMs: 20, paragraphPauseMs: 30, mistakeRate: 0 },
      publish: { chapterGapMs: 200, retry: 0 },
    });
    check('settings:fast', s.typing && s.typing.speed === 22 && s.publish && s.publish.chapterGapMs === 200, { speed: s.typing && s.typing.speed, gap: s.publish && s.publish.chapterGapMs });
    return { speed: s.typing.speed, gap: s.publish.chapterGapMs };
  });

  /* ---------------- 3. 新建作品（真实点击） ---------------- */
  let projectId = '';
  await phase('project:create', async () => {
    await click('#projectPicker', '作品选择器');
    await waitUntil(async () => js('(function(){ var p = document.getElementById("projectPop"); return !!(p && p.classList.contains("open")); })()'), 6000, '作品弹层展开');
    await clickExpr('(function(){ var items = Array.prototype.slice.call(document.querySelectorAll("#projectPop .picker-item")); for (var i = 0; i < items.length; i++) { if (String(items[i].textContent || "").indexOf("新建作品") >= 0) return items[i]; } return null; })()', '新建作品');
    await waitUntil(async () => js('(function(){ var m = document.getElementById("modalMask"); return !!(m && !m.hidden && document.getElementById("modalInput")); })()'), 6000, '新建作品弹窗');
    await setValue('#modalInput', 'E2E测试作品');
    await click('#modalOk', '确定');
    await waitUntil(async () => (await textOf('#projectName')).indexOf('E2E测试作品') >= 0, 10000, '作品已创建');
    const list = await api('project:list');
    const p = list.filter((x) => x.name === 'E2E测试作品')[0];
    check('project:create', !!p, { count: list.length, id: p && p.id });
    projectId = p ? p.id : '';
    return { id: projectId };
  });

  /* ---------------- 4. 创作台参数 ---------------- */
  await phase('studio:params', async () => {
    await click('.rail-btn[data-view="studio"]', '创作台');
    await setValue('#direction', '都市异能：被裁员的算法工程师意外获得看见“命运漏洞”的能力，冷峻克制，节奏快，每章一个反转。');
    await setValue('#chaptersPerRun', 2);
    await setValue('#platform', 'mock');
    let checked = await js('(function(){ var el = document.getElementById("autoPublish"); return el ? !!el.checked : null; })()');
    if (!checked) {
      // 只点「自动上架」那个开关的滑轨，别误点到相邻的开关
    try { await click('#autoPublish + .track', '自动上架开关'); } catch (e) { notes.push('点击开关失败，回退到 JS click：' + e.message); }
      await sleep(120);
      checked = await js('(function(){ var el = document.getElementById("autoPublish"); return el ? !!el.checked : null; })()');
      if (!checked) { await js('document.getElementById("autoPublish").click()'); notes.push('自动上架开关用 JS click 兜底'); }
      checked = await js('(function(){ var el = document.getElementById("autoPublish"); return el ? !!el.checked : null; })()');
    }
    const params = await js('(function(){ return { dir: document.getElementById("direction").value.length, chapters: document.getElementById("chaptersPerRun").value, platform: document.getElementById("platform").value, autoPublish: document.getElementById("autoPublish").checked }; })()');
    check('studio:params', params.chapters === '2' && params.platform === 'mock' && params.autoPublish === true && params.dir > 10, params);
    return params;
  });

  /* ---------------- 5. 打开沙盒站点 + 登录 ---------------- */
  let mockTab = null;
  await phase('mock:login', async () => {
    await click('.rail-btn[data-view="browser"]', '浏览器');
    await click('#btnOpenMock', '沙盒站点');
    await waitUntil(async () => {
      const st = await api('browser:state');
      return st.tabs && st.tabs.length > 0;
    }, 20000, '沙盒标签页出现');
    await waitUntil(() => js('(function(){ var p = document.getElementById("browserPane"); return !!(p && p.offsetParent !== null); })()'), 8000, '内置浏览器面板展开');
    await sleep(1200);
    const st = await api('browser:state');
    const active = st.tabs.filter((t) => t.id === st.activeId)[0] || st.tabs[0];
    mockTab = active ? browser.tabs.get(active.id) : null;
    check('mock:tab', !!mockTab, st.tabs.map((t) => ({ site: t.site, url: t.url })));

    // 用地址栏导航到登录页（真实 UI 操作）
    await setValue('#urlInput', mockUrl + '/login');
    await click('#btnGo', '地址栏访问');
    await waitUntil(async () => {
      const s2 = await api('browser:state');
      const t = s2.tabs.filter((x) => x.site === 'mock')[0];
      return !!(t && String(t.url).indexOf('/login') >= 0);
    }, 20000, '登录页加载');

    const tabWc = mockTab.view.webContents;
    await tabWc.executeJavaScript('(function(){ var u = document.getElementById("ns-user"); var p = document.getElementById("ns-pass"); var f = document.querySelector("form"); if (!u || !p || !f) return "no-form"; u.value = "e2e-author"; p.value = "e2e-pass"; f.submit(); return "submitted"; })()', true);
    await waitUntil(async () => {
      const u = String(tabWc.getURL());
      return u.indexOf('/login') < 0 && u.indexOf('/author') >= 0;
    }, 20000, '登录跳转 /author');
    const logged = await tabWc.executeJavaScript('(function(){ var t = document.body ? document.body.innerText : ""; return { url: location.href, hasLogin: /登录/.test(t) && !!document.querySelector("input[type=password]"), text: t.slice(0, 40) }; })()', true);
    check('mock:login', !logged.hasLogin && !!logged.url, logged);
    return logged;
  });

  /* ---------------- 6. 自动创作 + 上架 ---------------- */
  let job = null;
  await phase('autopilot', async () => {
    await click('.rail-btn[data-view="studio"]', '创作台');
    await sleep(200);
    await dismissOnboard();
  await click('#btnAutopilot', '自动创作 + 上架');
    const start = Date.now();
    const timeout = Number(process.env.NS_E2E_JOB_TIMEOUT || 420000);
    let last = null;
    while (Date.now() - start < timeout) {
      let list = [];
      try { list = await api('job:list'); } catch (e) { list = []; }
      if (list && list.length) {
        last = list[list.length - 1];
        const stage = String(last.stage || '') + ' | ' + String(last.status || '');
        if (!jobStages.length || jobStages[jobStages.length - 1].stage !== stage) jobStages.push({ at: now(), stage: stage, percent: last.percent });
        if (['done', 'failed', 'cancelled'].indexOf(last.status) >= 0) break;
      }
      await sleep(500);
    }
    job = last;
    check('autopilot:status', !!last && last.status === 'done', last ? { status: last.status, stage: last.stage, error: last.error, ms: Date.now() - start } : '没有任何 job');
    // 实时 token 统计：任务结束后应累计出输出 token 与速度
    const u = last && last.usage;
    check('usage:recorded', !!(u && u.completionTokens > 0 && u.tps >= 0), u ? { out: u.completionTokens, tps: u.tps, chapters: u.chapters, source: u.source } : '没有 usage');
    return last ? { id: last.id, status: last.status, stage: last.stage, error: last.error, result: last.result } : null;
  });

  /* ---------------- 6b. 任务结束后创作台参数不应被刷新重置 ---------------- */
  await phase('studio:params-after-job', async () => {
    await sleep(400);
    const params = await js('(function(){ return { chapters: document.getElementById("chaptersPerRun").value, platform: document.getElementById("platform").value, autoPublish: document.getElementById("autoPublish").checked, direction: document.getElementById("direction").value.length }; })()');
    check('studio:params-stable', params.chapters === '2' && params.autoPublish === true, params);
    return params;
  });

  let fqProject = null;
  /* ---------------- 6c. 番茄仿真站点：真实结构走一遍发布 ---------------- */
  await phase('fq:publish', async () => {
    // 1) 注册一个指向 /fq 的站点配置（结构与番茄作者后台一致）
    const sites = await api('site:state');
    const fq = Object.assign({}, (sites && sites.mock) || {}, {
      name: '番茄仿真',
      baseUrl: mockUrl + '/fq',
      loginPath: '/login',
      workbenchPath: '/author',
      selectors: {},
    });
    await api('site:save', { site: 'fqtest', cfg: fq });

    // 2) 新建一个作品并写一章（不经过 UI，直接落库）
    const pj = await api('project:create', { name: '番茄仿真作品' });
    await api('project:update', {
      id: pj.id,
      patch: {
        meta: { title: '仿真书', synopsis: '用于验证番茄结构', protagonist: { name: '沈砚' }, tags: ['都市'], platformCreatedAt: Date.now() },
        chapters: [{ index: 1, title: '雨夜', content: '雨点砸在铁皮上。'.repeat(120), status: 'written' }],
      },
    });

    // 3) 先把书建到仿真站点里（模拟平台上已有这本书）
    await fetch(mockUrl + '/api/book', {
      method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: 'ns_session=mock' },
      body: JSON.stringify({ title: '仿真书', synopsis: '用于验证番茄结构', protagonist: '沈砚' }),
    });

    // 4) 跑发布任务
    await api('job:create', { type: 'publish', projectId: pj.id, platform: 'fqtest', chaptersPerRun: 1, createBook: false, fillMeta: false, typingSpeed: 30 });
    const start = Date.now();
    let last = null;
    while (Date.now() - start < 180000) {
      const list = await api('job:list');
      if (list && list.length) {
        last = list[list.length - 1];
        if (['done', 'failed', 'cancelled'].indexOf(last.status) >= 0) break;
      }
      await sleep(500);
    }
    const st = await fetch(mockUrl + '/api/state', { headers: { Cookie: 'ns_session=mock' } }).then(r => r.json());
    const published = (st.chapters || []).filter(c => c.title === '雨夜');
    fqProject = { id: pj.id };
    check('fq:publish', !!(last && last.status === 'done' && published.length === 1), {
      status: last && last.status, stage: last && last.stage, error: last && last.error,
      chapters: (st.chapters || []).map(c => ({ t: c.title, w: c.words, s: c.status })),
      logs: ((last && last.logs) || []).slice(-8).map(l => l.text),
    });
    return { id: pj.id };
  });

  /* ---------------- 6d. 重复发布应跳过（平台已有同名章节） ---------------- */
  await phase('fq:dedupe', async () => {
    const pj = fqProject;
    if (!pj) { check('fq:dedupe', false, { reason: 'no project' }); return null; }
    // 本地状态改回 written，模拟「本地以为没发、平台其实已发」
    const cur = await api('project:get', pj.id);
    const chs = (cur.chapters || []).map(c => Object.assign({}, c, { status: 'written' }));
    await api('project:update', { id: pj.id, patch: { chapters: chs } });
    await api('job:create', { type: 'publish', projectId: pj.id, platform: 'fqtest', chaptersPerRun: 1, createBook: false, fillMeta: false, typingSpeed: 40 });
    const start = Date.now();
    let last = null;
    while (Date.now() - start < 120000) {
      const list = await api('job:list');
      if (list && list.length) {
        last = list[list.length - 1];
        if (['done', 'failed', 'cancelled'].indexOf(last.status) >= 0) break;
      }
      await sleep(500);
    }
    const st = await fetch(mockUrl + '/api/state', { headers: { Cookie: 'ns_session=mock' } }).then(r => r.json());
    const same = (st.chapters || []).filter(c => c.title === '雨夜');
    const logs = ((last && last.logs) || []).map(l => l.text).join(' | ');
    check('fq:dedupe', !!(last && last.status === 'done' && same.length === 1 && /跳过这一章/.test(logs)), {
      status: last && last.status, count: same.length, logs: logs.slice(-160),
    });
    return { id: pj.id };
  });

  /* ---------------- 6e. 发布试跑：填了但不发 ---------------- */
  await phase('fq:dryrun', async () => {
    const pj = fqProject;
    if (!pj) { check('fq:dryrun', false, { reason: 'no project' }); return null; }
    const cur = await api('project:get', pj.id);
    const chs = (cur.chapters || []).concat([{ index: 99, title: '试跑章', content: '试跑内容。'.repeat(150), status: 'written' }]);
    await api('project:update', { id: pj.id, patch: { chapters: chs } });
    await api('job:create', { type: 'publish', projectId: pj.id, platform: 'fqtest', chaptersPerRun: 1, onlyIndex: 99, createBook: false, fillMeta: false, dryRunPublish: true, typingSpeed: 40 });
    const start = Date.now();
    let last = null;
    while (Date.now() - start < 120000) {
      const list = await api('job:list');
      if (list && list.length) {
        last = list[list.length - 1];
        if (['done', 'failed', 'cancelled'].indexOf(last.status) >= 0) break;
      }
      await sleep(500);
    }
    const st = await fetch(mockUrl + '/api/state', { headers: { Cookie: 'ns_session=mock' } }).then(r => r.json());
    const dry = (st.chapters || []).filter(c => c.title === '试跑章');
    const logs = ((last && last.logs) || []).map(l => l.text).join(' | ');
    check('fq:dryrun', !!(last && last.status === 'done' && dry.length === 0 && /试跑模式不点发布/.test(logs)), {
      status: last && last.status, published: dry.length, logs: logs.slice(-160),
    });
    return { id: pj.id };
  });

  /* ---------------- 6f. 番茄仿真站建书：字段名与真实一致 ---------------- */
  await phase('fq:createbook', async () => {
    const pj = await api('project:create', { name: '仿真建书作品' });
    await api('project:update', {
      id: pj.id,
      patch: { meta: { title: '雾城清理人', synopsis: '冬至这天，雾城又少了一个人。'.repeat(4), protagonist: { name: '陆昭' }, tags: ['都市'], genre: '都市异能' } },
    });
    await api('job:create', { type: 'book', projectId: pj.id, platform: 'fqtest', createBook: true });
    const start = Date.now();
    let last = null;
    while (Date.now() - start < 120000) {
      const list = await api('job:list');
      if (list && list.length) {
        last = list[list.length - 1];
        if (['done', 'failed', 'cancelled'].indexOf(last.status) >= 0) break;
      }
      await sleep(400);
    }
    const st = await fetch(mockUrl + '/api/state', { headers: { Cookie: 'ns_session=mock' } }).then(r => r.json());
    const made = (st.books || []).filter(b => b.title === '雾城清理人');
    const logs = ((last && last.logs) || []).map(l => l.text).join(' | ');
    check('fq:createbook', !!(last && last.status === 'done' && made.length === 1 && String(made[0].protagonist || '').length > 0 && String(made[0].contentTags || '').length > 0), {
      status: last && last.status, made: made.map(b => ({ t: b.title, p: b.protagonist, tags: b.tags, chips: b.contentTags })), logs: logs.slice(-240),
    });
    return { id: pj.id };
  });

  /* ---------------- 7. 沙盒站点数据 + 项目章节状态 ---------------- */
  await phase('assert:mock-state', async () => {
    const host = getMock();
    const state = (host && host.state) || { books: [], chapters: [] };
    const book = (state.books || [])[0];
    check('mock:book-created', !!book, book ? { id: book.id, title: book.title } : '沙盒站点没有作品');
    const chapters = (state.chapters || []).filter((c) => !book || c.bookId === book.id).sort((a, b) => a.index - b.index);
    check('mock:chapters>=2', chapters.length >= 2, chapters.length);
    const bad = [];
    chapters.forEach((c) => {
      const nospace = String(c.content || '').replace(/\s/g, '').length;
      const rec = { index: c.index, title: c.title, noSpace: nospace, words: c.words, status: c.status };
      checks.push({ name: 'mock:chapter-' + c.index, ok: nospace > 300 && !!String(c.title || '').trim(), detail: rec });
      if (!(nospace > 300 && String(c.title || '').trim())) bad.push(rec);
    });
    check('mock:chapters-content', bad.length === 0, bad);
    check('mock:chapters-published', chapters.length > 0 && chapters.every((c) => c.status === 'published'), chapters.map((c) => c.status));
    notes.push('沙盒站点作品：' + ((state.books || []).map((b) => b.title).join(' / ') || '无'));

    const proj = projectId ? await api('project:get', projectId) : null;
    if (!proj) { check('project:chapters', false, '项目不存在'); return; }
    const list = (proj.chapters || []).map((c) => ({ index: c.index, title: c.title, status: c.status, words: c.words }));
    check('project:chapters>=2', list.length >= 2, list);
    check('project:published', list.length >= 2 && list.every((c) => c.status === 'published'), list);
    return { mock: { book: book && book.title, chapters: chapters.map((c) => ({ index: c.index, words: c.words, status: c.status })) }, project: list };
  });

  /* ---------------- 8. 左侧视图切换 ---------------- */
  const VIEWS = ['studio', 'meta', 'chapters', 'browser', 'materials', 'settings'];
  await phase('views:switch', async () => {
    const out = [];
    for (let i = 0; i < VIEWS.length; i++) {
      const v = VIEWS[i];
      await click('.rail-btn[data-view="' + v + '"]', v);
      await sleep(160);
      const info = await js('(function(){ var el = document.getElementById("view-' + v + '"); if (!el) return { exists: false }; var r = el.getBoundingClientRect(); var shown = Array.prototype.slice.call(document.querySelectorAll(".view")).filter(function (x) { return !x.hidden; }).map(function (x) { return x.id; }); return { exists: true, w: Math.round(r.width), h: Math.round(r.height), visible: shown, active: (document.querySelector(".rail-btn.active") || {}).dataset ? document.querySelector(".rail-btn.active").dataset.view : "" }; })()');
      const ok = info.exists && info.visible.length === 1 && info.visible[0] === 'view-' + v && info.w > 50 && info.h > 50 && info.active === v;
      checks.push({ name: 'view:' + v, ok: ok, detail: info });
      if (!ok) failures.push({ name: 'view:' + v, detail: info });
      out.push({ view: v, ok: ok, w: info.w, h: info.h });
    }
    // 回到创作台，便于截图
    await click('.rail-btn[data-view="studio"]', '创作台');
    return out;
  });

  /* ---------------- 9. 训练数据库窗口 ---------------- */
  let dbShotWin = null;
  await phase('db:window', async () => {
    await api('db:openWindow');
    await waitUntil(async () => { const w = BrowserWindow.getAllWindows().filter((x) => x !== mainWindow && !x.isDestroyed()); return w.length > 0; }, 20000, '训练数据库窗口出现');
    dbShotWin = BrowserWindow.getAllWindows().filter((x) => x !== mainWindow && !x.isDestroyed())[0];
    watchConsole(dbShotWin.webContents, 'db');
    await waitUntil(async () => { try { return (await dbShotWin.webContents.executeJavaScript('document.readyState', true)) === 'complete'; } catch (e) { return false; } }, 20000, '训练库页面加载');
    await waitUntil(async () => dbShotWin.webContents.executeJavaScript('!!document.getElementById("docList") && !!document.getElementById("searchInput")', true), 15000, '训练库 DOM 就绪');
    const title = await dbShotWin.webContents.executeJavaScript('(function(){ return (document.querySelector(".db-title h1") || {}).textContent || ""; })()', true);
    check('db:window', /训练数据库/.test(title), { title: title, windows: BrowserWindow.getAllWindows().length });

    const tmp = path.join(app.getPath('temp'), 'novelstudio-e2e-sample.txt');
    fs.writeFileSync(tmp, SAMPLE_TXT, 'utf8');
    const imported = await api('db:importPaths', [tmp]);
    check('db:import', Array.isArray(imported) && imported.length === 1 && !!String(imported[0].category || '').trim(), imported.map((d) => ({ name: d.name, category: d.category, chunks: d.chunkCount })));

    const docs = await api('db:list');
    check('db:list', docs.length === 1 && !!String(docs[0].category || '').trim(), docs.map((d) => ({ name: d.name, category: d.category, chars: d.chars })));
    // 索引是导入后异步建的，这里最多等 12 秒（以前偶发拿到空结果导致误报失败）
    let hits = [];
    try {
      await waitUntil(async () => {
        hits = await api('db:search', { query: '灯塔', k: 10 });
        return Array.isArray(hits) && hits.length > 0;
      }, 12000, 'BM25 索引就绪');
    } catch (e) { hits = await api('db:search', { query: '灯塔', k: 10 }); }
    check('db:search', hits.length > 0 && hits[0].docId === (docs[0] && docs[0].id), hits.slice(0, 3).map((h) => ({ name: h.name, score: h.score, snippet: String(h.text || '').slice(0, 30) })));

    // 训练库窗口 UI 是否跟着刷新（db:changed → reload）
    await waitUntil(async () => {
      const n = await dbShotWin.webContents.executeJavaScript('document.querySelectorAll("#docList .doc-row").length', true);
      return n >= 1;
    }, 15000, '训练库列表刷新');
    const uiRows = await dbShotWin.webContents.executeJavaScript('(function(){ return { rows: document.querySelectorAll("#docList .doc-row").length, meta: (document.getElementById("listMeta") || {}).textContent || "", status: (document.getElementById("dbStatus") || {}).textContent || "" }; })()', true);
    check('db:window-ui', uiRows.rows >= 1, uiRows);

    // 点开一条素材 → 右侧详情（AI 分析 + 索引片段预览）
    const dbClick = async (selector, label) => {
      const rect = await dbShotWin.webContents.executeJavaScript('(function(){ var el = document.querySelector(' + JSON.stringify(selector) + '); if (!el) return null; el.scrollIntoView({ block: "center" }); var r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height }; })()', true);
      if (!rect || rect.w < 2) throw new Error('不可点击：' + label);
      const x = Math.round(rect.x), y = Math.round(rect.y);
      dbShotWin.webContents.sendInputEvent({ type: 'mouseMove', x: x, y: y });
      await sleep(30);
      dbShotWin.webContents.sendInputEvent({ type: 'mouseDown', x: x, y: y, button: 'left', clickCount: 1 });
      await sleep(45);
      dbShotWin.webContents.sendInputEvent({ type: 'mouseUp', x: x, y: y, button: 'left', clickCount: 1 });
      await sleep(200);
    };
    try { await dbClick('#docList .doc-row', '素材行'); } catch (e) { notes.push('素材行点击失败：' + e.message); }
    let detailOk = await dbShotWin.webContents.executeJavaScript('(function(){ var b = document.getElementById("detailBody"); return !!(b && !b.hidden && String(b.textContent || "").length > 20); })()', true);
    if (!detailOk) {
      await dbShotWin.webContents.executeJavaScript('(function(){ var el = document.querySelector("#docList .doc-row"); if (el) el.click(); })()', true);
      notes.push('素材行点击用 JS click 兜底');
      await sleep(400);
      detailOk = await dbShotWin.webContents.executeJavaScript('(function(){ var b = document.getElementById("detailBody"); return !!(b && !b.hidden && String(b.textContent || "").length > 20); })()', true);
    }
    const detail = await dbShotWin.webContents.executeJavaScript('(function(){ var b = document.getElementById("detailBody"); return { title: (b && b.querySelector("h2") ? b.querySelector("h2").textContent : ""), chunks: b ? b.querySelectorAll(".chunk").length : 0, status: (document.getElementById("dbStatus") || {}).textContent || "" }; })()', true);
    check('db:detail', detailOk && detail.chunks >= 1, detail);
    return { docs: docs.length, hits: hits.length, ui: uiRows, detail: detail };
  });

  /* ---------------- 10. 截图 ---------------- */
  const captureMain = async (name) => {
    const img = await wc.capturePage();
    const dip = img.getSize();
    const base = toBitmapInfo(img);
    let composed = false;
    try {
      const tab = browser && browser.active ? browser.active() : null;
      const b = browser && browser.bounds;
      if (tab && b && b.width > 40 && b.height > 40) {
        const vi = await tab.view.webContents.capturePage();
        const src = toBitmapInfo(vi);
        if (src.w > 20 && src.h > 20) {
          const s = base.w / Math.max(1, dip.width);
          pasteRegion(base, src, { x: Math.round(b.x * s), y: Math.round(b.y * s), w: Math.round(b.width * s), h: Math.round(b.height * s) });
          composed = true;
        }
      }
    } catch (e) { notes.push('浏览器面板叠加失败（截图仍保存）：' + e.message); }
    const out = nativeImage.createFromBitmap(base.buf, { width: base.w, height: base.h, scaleFactor: 1 });
    const file = path.join(SHOT_DIR, name);
    fs.writeFileSync(file, out.toPNG());
    const st = bitmapStats(base.buf);
    return { file: file, width: base.w, height: base.h, bytes: fs.statSync(file).size, overlay: composed, mean: Number(st.mean.toFixed(1)), std: Number(st.std.toFixed(2)) };
  };

  const layouts = [];
  await phase('shots', async () => {
    fs.mkdirSync(SHOT_DIR, { recursive: true });
    const sizes = [[1440, 900], [1180, 760], [980, 680]];
    for (let i = 0; i < sizes.length; i++) {
      const w = sizes[i][0], h = sizes[i][1];
      mainWindow.setSize(w, h);
      await sleep(600);
      if (w <= 980) {
        // 窄窗口下内置浏览器是悬浮抽屉（<1040px 的响应式断点），截图前先收起，展示整幅单列布局
        try { await click('#btnCloseBrowser', '收起内置浏览器'); } catch (e) { notes.push('收起浏览器面板失败：' + e.message); }
        await sleep(300);
      }
      layouts.push(Object.assign({ size: w + 'x' + h }, await js('(function(){ var rail = document.getElementById("rail"); var lbl = document.querySelector(".rail-btn span"); var host = document.getElementById("browserHost"); var r = host ? host.getBoundingClientRect() : null; return { iw: window.innerWidth, ih: window.innerHeight, dpr: window.devicePixelRatio, rail: rail ? Math.round(rail.getBoundingClientRect().width) : 0, railLabel: lbl ? getComputedStyle(lbl).display : "", paneOpen: document.body.classList.contains("browser-open"), host: r ? { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } : null }; })()')));
      await js('(function(){ return new Promise(function (r) { requestAnimationFrame(function () { requestAnimationFrame(function () { r(1); }); }); }); })()');
      await sleep(150);
      const info = await captureMain('ui-' + w + 'x' + h + '.png');
      shots.push(info);
      check('shot:ui-' + w + 'x' + h, info.bytes > 8000 && info.std > 2, info);
    }
    if (dbShotWin && !dbShotWin.isDestroyed()) {
      dbShotWin.setSize(1180, 780);
      await sleep(600);
      const img = await dbShotWin.webContents.capturePage();
      const base = toBitmapInfo(img);
      const out = nativeImage.createFromBitmap(base.buf, { width: base.w, height: base.h, scaleFactor: 1 });
      const file = path.join(SHOT_DIR, 'db-1180x780.png');
      fs.writeFileSync(file, out.toPNG());
      const st = bitmapStats(base.buf);
      const info = { file: file, width: base.w, height: base.h, bytes: fs.statSync(file).size, overlay: false, mean: Number(st.mean.toFixed(1)), std: Number(st.std.toFixed(2)) };
      shots.push(info);
      check('shot:db-1180x780', info.bytes > 8000 && info.std > 2, info);
    } else {
      check('shot:db-1180x780', false, '训练数据库窗口不可用');
    }
    return shots;
  });

  check('console:no-errors', consoleErrors.length === 0, consoleErrors.slice(0, 8));

  const ok = failures.length === 0;
  const result = {
    ok: ok,
    startedAt: new Date(T0).toISOString(),
    durationMs: now(),
    checks: checks,
    failures: failures,
    phases: phases,
    job: job ? { id: job.id, status: job.status, stage: job.stage, percent: job.percent, error: job.error, result: job.result, logs: (job.logs || []).slice(-12) } : null,
    jobStages: jobStages,
    shots: shots,
    layouts: layouts,
    consoleErrors: consoleErrors.slice(0, 30),
    notes: notes,
    env: { dataDir: ctx.dir, shotDir: SHOT_DIR, mockUrl: mockUrl, electron: process.versions.electron, chrome: process.versions.chrome },
  };
  return result;
}

module.exports = { runE2E: runE2E };