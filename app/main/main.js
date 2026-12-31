'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, Tray, Menu, nativeImage, globalShortcut, safeStorage, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const { Logger } = require('../util/logger.js');
const { Settings } = require('../store/settings.js');
const { ProjectStore } = require('../store/projects.js');
const { TrainingDB } = require('../store/training.js');
const { KnowledgeIndex } = require('../store/knowledge.js');
const { Updater } = require('../update/updater.js');
const { AI } = require('../ai/llm.js');
const { Writer } = require('../ai/writer.js');
const { BrowserManager } = require('../browser/manager.js');
const { Cdp } = require('../browser/cdp.js');
const { SiteDriver } = require('../sites/driver.js');
const { pickElement, flashElement } = require('../browser/picker.js');
const { locate } = require('../browser/pagectl.js');

let textfile = null;
try { textfile = require('../util/textfile.js'); } catch (e) { /* 可选模块 */ }

function readAnyText(fp) {
  const stat = fs.statSync(fp);
  if (textfile && typeof textfile.readTextFile === 'function') {
    try {
      const info = textfile.readTextFile(fp);
      return { text: info.text, bytes: info.bytes || stat.size, encoding: info.encoding || 'utf-8', invalid: !!info.invalid };
    } catch (e) { /* 回退 */ }
  }
  return { text: fs.readFileSync(fp, 'utf8'), bytes: stat.size, encoding: 'utf-8', invalid: false };
}
const { Publisher } = require('../publish/publisher.js');
const { JobRunner } = require('../jobs/runner.js');

const APP_ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(__dirname, '..', 'renderer');
const isMac = process.platform === 'darwin';

let mainWindow = null;
let dbWindow = null;
let floatWindow = null;
let browser = null;
let tray = null;
let trayTip = '墨引 · AI 小说工坊';
let isQuitting = false;

function backgroundEnabled() {
  try { return ctx && ctx.settings.get('ui.background', true) !== false; } catch (e) { return true; }
}
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) { createMainWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ============ 全局 AI 浮窗 ============
function createFloatWindow() {
  if (floatWindow && !floatWindow.isDestroyed()) return floatWindow;
  const saved = (ctx && ctx.settings && ctx.settings.get('ui.floatBounds')) || {};
  floatWindow = new BrowserWindow({
    width: Math.max(320, saved.width || 400),
    height: Math.max(380, saved.height || 560),
    x: saved.x, y: saved.y,
    minWidth: 300, minHeight: 360,
    frame: false,           // 无边框：自绘标题栏拖动
    transparent: false,
    backgroundColor: '#0d1018',
    resizable: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    title: '墨引 AI 浮窗',
    icon: path.join(RENDERER, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  floatWindow.loadFile(path.join(RENDERER, 'float.html'));
  floatWindow.setAlwaysOnTop(true, 'floating');
  floatWindow.once('ready-to-show', () => { try { floatWindow.show(); floatWindow.focus(); } catch (e) {} });
  const persist = () => {
    try {
      if (!floatWindow || floatWindow.isDestroyed() || !ctx) return;
      const b = floatWindow.getBounds();
      ctx.settings.patch({ ui: { floatBounds: b } });
    } catch (e) {}
  };
  floatWindow.on('resize', persist);
  floatWindow.on('move', persist);
  // —— 贴边吸附：拖动结束后，若距屏幕工作区边缘 < 24px 则吸附 ——
  const snapToEdge = () => {
    try {
      if (!floatWindow || floatWindow.isDestroyed() || !ctx) return;
      const b = floatWindow.getBounds();
      const wa = screen.getDisplayMatching(b).workArea;
      const M = 24;
      let nx = b.x, ny = b.y;
      if (Math.abs(b.x - wa.x) <= M) nx = wa.x;
      else if (Math.abs((b.x + b.width) - (wa.x + wa.width)) <= M) nx = wa.x + wa.width - b.width;
      if (Math.abs(b.y - wa.y) <= M) ny = wa.y;
      else if (Math.abs((b.y + b.height) - (wa.y + wa.height)) <= M) ny = wa.y + wa.height - b.height;
      if (nx !== b.x || ny !== b.y) floatWindow.setBounds({ x: nx, y: ny, width: b.width, height: b.height }, false);
    } catch (e) {}
  };
  floatWindow.on('moved', snapToEdge);
  floatWindow.on('closed', () => { floatWindow = null; });
  return floatWindow;
}

function showFloatWindow() {
  if (!floatWindow || floatWindow.isDestroyed()) { createFloatWindow(); return; }
  try { floatWindow.show(); floatWindow.setAlwaysOnTop(true, 'floating'); floatWindow.focus(); } catch (e) {}
}

function toggleFloatWindow() {
  if (floatWindow && !floatWindow.isDestroyed() && floatWindow.isVisible()) {
    try { floatWindow.hide(); } catch (e) {}
  } else {
    showFloatWindow();
  }
}
function updateTrayTip(text) {
  trayTip = text || trayTip;
  if (tray) { try { tray.setToolTip(trayTip); } catch (e) {} }
}
/** 创建托盘：关窗后程序仍在这里，双击/菜单可唤回 */
function ensureTray() {
  if (tray) return tray;
  try {
    let icon = nativeImage.createFromPath(path.join(RENDERER, 'icon.png'));
    if (icon.isEmpty()) icon = nativeImage.createEmpty();
    else icon = icon.resize({ width: 16, height: 16 });
    tray = new Tray(icon);
    tray.setToolTip(trayTip);
    const rebuild = () => {
      if (!tray) return;
      const menu = Menu.buildFromTemplate([
        { label: '显示主窗口', click: () => showMainWindow() },
        { label: '隐藏窗口（继续后台运行）', click: () => { try { mainWindow && mainWindow.hide(); } catch (e) {} } },
        { type: 'separator' },
        { label: 'AI 浮窗', click: () => toggleFloatWindow() },
        { label: 'AI 诊断', click: () => { showMainWindow(); try { mainWindow.webContents.send('diag:open'); } catch (e) {} } },
        { label: trayTip, enabled: false },
        { type: 'separator' },
        { label: '退出墨引', click: () => { isQuitting = true; app.quit(); } },
      ]);
      tray.setContextMenu(menu);
    };
    rebuild();
    tray.on('double-click', () => showMainWindow());
    tray.on('click', () => showMainWindow());
    global.__rebuildTray = rebuild;
    return tray;
  } catch (e) {
    try { ctx && ctx.logger && ctx.logger.warn && ctx.logger.warn('托盘创建失败：' + e.message); } catch (e2) {}
    return null;
  }
}
let ctx = null;

function dataDir() {
  const custom = process.env.NS_DATA_DIR;
  if (custom) { fs.mkdirSync(custom, { recursive: true }); return custom; }
  const dir = path.join(app.getPath('userData'), 'novelstudio');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload);
}

/** 广播到所有窗口（训练库是独立 BrowserWindow，只推主窗口会收不到） */
function broadcast(channel, payload) {
  for (const w of BrowserWindow.getAllWindows()) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, payload);
  }
}

async function bootstrap() {
  const dir = dataDir();
  const logger = new Logger(path.join(dir, 'logs'));
  const settings = new Settings(dir);
  // 商用安全：AI API Key 落盘加密（Electron safeStorage/DPAPI），进程内读取时解密
  let aiKeyPlain = '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      settings.setCipher({
        encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
        decrypt: (b64) => safeStorage.decryptString(Buffer.from(b64, 'base64')),
      });
      settings.save(); // 触发一次加密落盘（旧明文 key 转密文；幂等）
    }
  } catch (e) { /* 加密不可用时保持明文（仅本机开发/无密钥环环境） */ }
  aiKeyPlain = settings.get('ai.apiKey', ''); // 解密后的明文（仅主进程持有，传给 ai-service）
  const projects = new ProjectStore(dir);
  const updater = new Updater({ current: app.getVersion() });

  // —— 启动独立服务（knowledge-service / ai-service）：就绪则用远程适配器，失败则进程内兜底 ——
  let svc = null;
  let ai = null, training = null, knowledge = null;
  try {
    const { startAll } = require('../../services/manager.js');
    const svcResult = await startAll(dir, { knowledge: { healthMs: 3000 }, ai: { healthMs: 3000, env: { NS_AI_APIKEY: aiKeyPlain } } });
    if (svcResult && svcResult.knowledge && svcResult.knowledge.ok && svcResult.ai && svcResult.ai.ok) {
      const { createAiAdapter, createTrainingAdapter, createKnowledgeAdapter } = require('../../services/adapters.js');
      ai = createAiAdapter(svcResult.ai.client, settings);
      training = createTrainingAdapter(svcResult.knowledge.client);
      knowledge = createKnowledgeAdapter(svcResult.knowledge.client);
      try { await ai.refreshHealth(); } catch (e) {}
      svc = svcResult;
      logger.ok('svc', '独立服务已就绪：knowledge=' + svcResult.knowledge.port + ' ai=' + svcResult.ai.port);
    }
  } catch (e) { logger.warn('svc', '启动独立服务失败，回退进程内：' + e.message); svc = null; }
  if (!ai || !training || !knowledge) {
    ai = new AI(settings, logger);
    training = new TrainingDB(dir, logger, settings);
    knowledge = new KnowledgeIndex(dir, logger, settings);
    svc = null;
  }

  // —— AI 成本护栏：按月 token 预算，超限拒绝新调用；每次调用后累计用量 ——
  let costGuard = null;
  try {
    const { createCostGuard } = require('../../services/costguard.js');
    costGuard = createCostGuard(settings, logger);
    if (ai && costGuard) {
      const wrapAi = (name) => {
        const orig = ai[name];
        if (typeof orig !== 'function') return;
        ai[name] = async function () {
          const g = costGuard.check();
          if (!g.ok) throw new Error(g.error);
          const out = await orig.apply(this, arguments);
          const usage = (out && out.usage) || ai.lastUsage || null;
          costGuard.record(usage, settings.get('ai.provider'));
          return out;
        };
      };
      ['chat', 'chatTools', 'plan', 'chapter', 'analyzeMaterial'].forEach(wrapAi);
    }
  } catch (e) { logger.warn('cost', '成本护栏未启用：' + e.message); }

  const writer = new Writer({ ai, projects, training, knowledge, settings, logger });
  const publisher = new Publisher({ settings, projects, logger, shotDir: path.join(dir, 'shots') });
  const deps = {
    logger, settings, projects, training, knowledge, ai, writer, publisher, updater, dir,
    svc: svc, costGuard: costGuard,
    getDriver: getDriver,
  };
  const runner = new JobRunner(deps);
  // 写作时事件很密（增量 + 用量 ≈ 15 次/秒），全量广播会把渲染进程拖慢：
  // 进度类消息按 120ms 节流，状态切换（开始/结束/失败）立即发。
  let lastJobPush = 0;
  let pendingJob = null;
  let pushTimer = null;
  const pushJob = (j) => {
    const terminal = j && j.status && j.status !== 'running';
    const now = Date.now();
    pendingJob = j;
    if (terminal || now - lastJobPush > 120) {
      lastJobPush = now;
      if (pushTimer) { clearTimeout(pushTimer); pushTimer = null; }
      pendingJob = null;
      send('job:update', j);
    } else if (!pushTimer) {
      pushTimer = setTimeout(function () {
        pushTimer = null;
        lastJobPush = Date.now();
        if (pendingJob) { send('job:update', pendingJob); pendingJob = null; }
      }, 120);
    }
  };
  runner.on('update', (j) => {
    pushJob(j);
    // 托盘提示同步任务状态：后台时也能看到跑到哪一步
    try {
      if (j && j.status === 'running') updateTrayTip('墨引 · 运行中：' + (j.stage || '处理中'));
      else if (j && j.status === 'done') updateTrayTip('墨引 · 已完成：' + (j.result && j.result.title ? j.result.title : '任务结束'));
      else if (j && j.status === 'failed') updateTrayTip('墨引 · 任务失败');
      else if (j && j.status === 'cancelled') updateTrayTip('墨引 · 已停止');
      if (global.__rebuildTray) global.__rebuildTray();
    } catch (e) {}
  });
  runner.on('job:event', (e) => send('job:event', e));
  deps.runner = runner;
  ctx = deps;
  logger.onLine((line) => send('log:line', line));
  if (training && typeof training.on === 'function') training.on('change', () => broadcast('db:changed', {}));
  if (knowledge && typeof knowledge.on === 'function') knowledge.on('change', () => broadcast('db:changed', {}));
  projects.on('change', (e) => send('project:changed', e));

  // —— 运行内核 + 能力注册表 + 内置 agent ——
  const { Kernel } = require('../kernel.js');
  const { createAgent } = require('../kernel/agent.js');
  const kernel = new Kernel({ settings, logger, version: app.getVersion() });
  ctx.kernel = kernel;
  ctx.agent = createAgent(kernel, ai, logger);

  kernel.ctx.ai = ai;
  kernel.ctx.projects = projects;
  kernel.ctx.settings = settings;
  kernel.ctx.logger = logger;
  kernel.ctx.knowledge = knowledge;
  kernel.ctx.training = training;
  kernel.ctx.runner = runner;
  kernel.ctx.writer = writer;
  kernel.ctx.publisher = publisher;
  // browser 在 createMainWindow() 中创建，稍后延迟注入

  try {
    const { register: registerNovel } = require('../kernel/plugins/novel.js');
    registerNovel(kernel);
  } catch (e) { ctx.logger.warn('kernel', '小说插件注册失败：' + e.message); }
  try {
    const { init: initDebug } = require('../browser/debugserver.js');
    initDebug(kernel);
  } catch (e) { ctx.logger.warn('kernel', '浏览器调试注册失败：' + e.message); }

  return deps;
}

async function ensureSiteTab(key, pathname) {
  const existing = Array.from(browser.tabs.values()).find(t => t.site === key);
  if (existing) { browser.activate(existing.id); return existing; }
  const cfg = ctx.settings.get('sites.' + key, {}) || {};
  let url;
  url = String(cfg.baseUrl || '').replace(/\/+$/, '') + (pathname || cfg.loginPath || '/');
  const tab = browser.create({ url: url, site: key, partition: 'persist:' + key, title: cfg.name || key });
  await new Promise(r => setTimeout(r, 700));
  return tab;
}

// 同一平台在一个会话里只保留一个 driver 实例：
// bookNav（记住的章节管理地址）这类状态才能跨任务复用，
// 否则每开一个任务都要重新走一遍「登录 → 作品列表 → 点卡片」。
const driverCache = new Map();

async function getDriver(projectId, platform, onEvent) {
  const key = platform || 'fanqie';
  let cfg = ctx.settings.get('sites.' + key, null);
  if (!cfg) throw new Error('未配置平台：' + key + '（只支持番茄小说 / 七猫中文网）');
  let baseUrl = cfg.baseUrl;

  const existing = Array.from(browser.tabs.values()).find(t => t.site === key);
  let tab = existing;
  // 已有可用的 driver（同一个 webContents 还活着）：直接复用，跳过重新登录/重新进作品
  const cached = driverCache.get(key);
  if (cached && cached.cdp && cached.cdp.wc && !cached.cdp.wc.isDestroyed()) {
    const wcNow = tab && tab.view && tab.view.webContents;
    if (!wcNow || cached.cdp.wc === wcNow) {
      cached.emit = (e) => { if (onEvent) onEvent(e); };
      cached.cfg = Object.assign({}, cfg, { baseUrl: baseUrl });
      cached.settings = ctx.settings;
      if (tab) browser.activate(tab.id);
      const href = String(cached.cdp.wc.getURL() || '');
      const warm = /\/main\/writer\//.test(href) && !/login|passport|signin/i.test(href);
      if (warm && await cached.onChapterManage().catch(function () { return false; })) {
        cached.loginChecked = true;
        cached.emit({ type: 'meta', text: '已在章节管理页，跳过登录与作品导航' });
        return cached;
      }
      if (warm && cached.bookNav && cached.bookNav.url) {
        cached.loginChecked = true;
        cached.emit({ type: 'meta', text: '复用上次的浏览器会话，不再重新登录' });
        return cached;
      }
      await cached.openWorkbench({ loginTimeoutMs: Number(process.env.NS_LOGIN_WAIT_MS || 600000), isAborted: () => false });
      return cached;
    }
  }
  if (!tab) {
    tab = browser.create({
      url: baseUrl + (cfg.loginPath || '/'),
      site: key,
      partition: 'persist:' + key,
      title: cfg.name,
    });
    await new Promise(r => setTimeout(r, 800));
  } else {
    browser.activate(tab.id);
  }
  const cdp = new Cdp(tab.view.webContents, ctx.logger);
  const driver = new SiteDriver({ cdp, site: key, cfg: Object.assign({}, cfg, { baseUrl: baseUrl }), settings: ctx.settings, logger: ctx.logger, emit: (e) => onEvent && onEvent(e) });
  await driver.openWorkbench({ loginTimeoutMs: Number(process.env.NS_LOGIN_WAIT_MS || 600000), isAborted: () => false });
  driver.loginChecked = true;
  driverCache.set(key, driver);
  return driver;
}

function createMainWindow() {
  const bounds = ctx.settings.get('ui.windowBounds') || { width: 1440, height: 900 };
  mainWindow = new BrowserWindow({
    width: Math.max(980, bounds.width || 1440),
    height: Math.max(640, bounds.height || 900),
    x: bounds.x, y: bounds.y,
    minWidth: 900, minHeight: 600,
    backgroundColor: '#0b0d13',
    show: false,
    title: '墨引 · AI 小说工坊',
    icon: path.join(RENDERER, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  mainWindow.loadFile(path.join(RENDERER, 'index.html'));
  mainWindow.once('ready-to-show', () => { mainWindow.show(); });

  browser = new BrowserManager({ window: mainWindow, settings: ctx.settings, logger: ctx.logger });
  browser.on('state', (s) => send('browser:state', s));
  // 延迟注入：browser 实例在 bootstrap 之后才创建，补到 kernel.ctx 供内核能力使用
  if (ctx.kernel) { ctx.kernel.ctx.browser = browser; }

  const persist = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    ctx.settings.patch({ ui: { windowBounds: b } });
  };
  mainWindow.on('resize', () => { persist(); });
  mainWindow.on('move', () => { persist(); });
  // 后台运行：点×只是隐藏到托盘，任务继续跑；真正退出走托盘菜单或 Ctrl+Q
  mainWindow.on('close', (e) => {
    const noTray = isE2EArg || !!process.env.NS_E2E || !!process.env.NS_E2E_PICKER || process.env.NS_NO_TRAY === '1';
    if (isQuitting || !backgroundEnabled() || noTray) return;
    e.preventDefault();
    persist();
    try { mainWindow.hide(); } catch (err) {}
    ensureTray();
    try {
      if (tray && !global.__bgHintShown) {
        global.__bgHintShown = true;
        tray.displayBalloon && tray.displayBalloon({
          title: '墨引仍在后台运行',
          content: '窗口已隐藏，任务继续进行。双击托盘图标可恢复窗口。',
        });
      }
    } catch (err) {}
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  // 商用安全：主窗口禁止导航到应用外页面（只允许 file:// 本地页面）
  try { mainWindow.webContents.on('will-navigate', (e, url) => { if (!/^file:/i.test(String(url || ''))) e.preventDefault(); }); } catch (e) {}
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

function createDbWindow() {
  if (dbWindow && !dbWindow.isDestroyed()) { dbWindow.focus(); return; }
  dbWindow = new BrowserWindow({
    width: 1180, height: 780, minWidth: 900, minHeight: 560,
    backgroundColor: '#0b0d13',
    title: '训练数据库 · 墨引',
    parent: mainWindow,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      devTools: !app.isPackaged,
    },
  });
  dbWindow.loadFile(path.join(RENDERER, 'db.html'));
  dbWindow.once('ready-to-show', () => dbWindow.show());
  dbWindow.on('closed', () => { dbWindow = null; });
}

function registerIpc() {
  // 商用安全：只允许「主窗口 / AI 浮窗 / 训练库窗口」的渲染进程调用 IPC。
  // 内置浏览器（WebContentsView）加载的是外部站点，无 preload 本已无法调用；
  // 这里再校验 sender 兜底，防止任何第三方窗口/视图注入调用。
  const allowedSender = (ev) => {
    try {
      const wc = ev && ev.sender;
      if (!wc) return true; // 无 sender（测试桩 / 内部调用）放行
      if (wc === (mainWindow && mainWindow.webContents)) return true;
      if (wc === (floatWindow && floatWindow.webContents)) return true;
      if (wc === (dbWindow && dbWindow.webContents)) return true;
      return false;
    } catch (e) { return false; }
  };
  const handle = (ch, fn) => ipcMain.handle(ch, async (ev, payload) => {
    try {
      if (!allowedSender(ev)) {
        ctx && ctx.logger.warn('ipc', '拒绝未知 sender 调用：' + ch);
        return { ok: false, error: 'unauthorized sender' };
      }
      return { ok: true, data: await fn(payload) };
    }
    catch (e) { ctx && ctx.logger.error('ipc', ch + ': ' + e.message); return { ok: false, error: e.message }; }
  });

  handle('app:init', async () => ({
    version: app.getVersion(),
    dataDir: ctx.dir,
    settings: ctx.settings.get(),
    projects: ctx.projects.list(),
    aiMode: ctx.ai.mode,
    apiReady: ctx.ai.apiReady,
  }));

  handle('settings:get', () => ctx.settings.get());
  handle('ai:presets', () => require('../ai/providers.js').PRESETS);
  handle('ai:test', async (p) => ctx.ai.test(p && p.provider));
  handle('ai:models', async (p) => ctx.ai.listModels(p && p.provider));
  // —— AI 成本护栏 ——
  handle('ai:cost', () => (ctx.costGuard && ctx.costGuard.stats()) || { enabled: false, used: 0, budget: 0, calls: 0, over: false });
  handle('ai:setBudget', (p) => { const b = Math.max(0, Math.floor(Number((p && p.budget) || 0))); ctx.settings.patch({ ai: Object.assign({}, ctx.settings.get('ai'), { monthlyTokenBudget: b }) }); return (ctx.costGuard && ctx.costGuard.stats()) || { budget: b }; });

  // —— AI 诊断：打开数据目录 / 收集环境并请 AI 分析 ——
  // —— 数据一键备份 / 恢复（tar 打包，排除日志与 Chromium 缓存）——
  const run = (cmd, args) => new Promise((resolve, reject) => {
    const cp = require('child_process').spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let err = '';
    cp.stderr.on('data', (d) => { err += String(d); });
    cp.on('error', reject);
    cp.on('close', (code) => { if (code === 0) resolve(); else reject(new Error((err || ('退出码 ' + code)).slice(0, 300))); });
  });
  handle('data:backup', async () => {
    const name = '墨引备份-' + new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-') + '.zip';
    const res = await dialog.showSaveDialog(mainWindow || floatWindow, {
      title: '保存数据备份', defaultPath: path.join(app.getPath('documents'), name),
      filters: [{ name: 'Zip 备份', extensions: ['zip'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };
    const zip = res.filePath;
    try { await run('tar', ['-a', '-c', '-f', zip, '-C', ctx.dir, '--exclude=logs', '--exclude=_chromium', '.']); }
    catch (e) { throw new Error('备份失败：' + e.message); }
    const st = require('fs').statSync(zip);
    ctx.logger.ok('backup', '已备份数据到 ' + zip + '（' + Math.round(st.size / 1048576) + ' MB）');
    return { file: zip, size: st.size };
  });
  handle('data:restore', async () => {
    const res = await dialog.showOpenDialog(mainWindow || floatWindow, {
      title: '选择备份文件', properties: ['openFile'],
      filters: [{ name: 'Zip 备份', extensions: ['zip'] }],
    });
    if (res.canceled || !res.filePaths[0]) return { canceled: true };
    const zip = res.filePaths[0];
    const os = require('os');
    const tmp = path.join(os.tmpdir(), 'moyin-restore-' + Date.now());
    require('fs').mkdirSync(tmp, { recursive: true });
    try { await run('tar', ['-xf', zip, '-C', tmp]); }
    catch (e) { try { require('fs').rmSync(tmp, { recursive: true, force: true }); } catch (e2) {} throw new Error('解压失败：' + e.message); }
    if (!require('fs').existsSync(path.join(tmp, 'settings.json'))) {
      try { require('fs').rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
      throw new Error('备份文件无效（缺少 settings.json）');
    }
    // 现有数据先挪到 .pre-restore，再换上新数据，随后自动重启生效
    const bak = ctx.dir + '.pre-restore-' + Date.now();
    try { require('fs').renameSync(ctx.dir, bak); } catch (e) {}
    try { require('fs').renameSync(tmp, ctx.dir); } catch (e) {}
    ctx.logger.ok('backup', '已恢复备份，即将重启应用');
    setTimeout(function () { try { app.relaunch(); app.exit(0); } catch (e) {} }, 600);
    return { restored: true };
  });

  handle('diag:ai', async () => {
    const parts = [];
    parts.push('应用版本：' + app.getVersion());
    parts.push('系统：' + process.platform + ' ' + process.arch);
    try {
      const prov = await (ctx.ai.current && ctx.ai.current());
      if (prov) parts.push('AI 服务商：' + (prov.name || prov.provider || '未配置') + ' · 模型：' + (prov.model || '未配置') + ' · Key：' + (prov.hasKey ? '已配置' : '缺失') + ' · 就绪：' + (prov.apiReady ? '是' : '否'));
      else parts.push('AI 服务商：未配置');
    } catch (e) { parts.push('AI 服务商：读取失败 ' + e.message); }
    if (ctx.svc) {
      const k = ctx.svc.knowledge, a = ctx.svc.ai;
      parts.push('知识库服务：' + (k && k.ok ? ('就绪 :' + k.port) : '未就绪（走进程内兜底）'));
      parts.push('AI 服务：' + (a && a.ok ? ('就绪 :' + a.port) : '未就绪（走进程内兜底）'));
    }
    try {
      const fsx = require('fs');
      const logsDir = path.join(ctx.dir, 'logs');
      const files = fsx.existsSync(logsDir) ? fsx.readdirSync(logsDir).filter(function (x) { return x.endsWith('.log'); }).sort().reverse() : [];
      if (files[0]) {
        const raw = fsx.readFileSync(path.join(logsDir, files[0]), 'utf8');
        const lines = raw.split(/\r?\n/).filter(function (x) { return x.trim(); }).slice(-30);
        parts.push('最近日志（' + files[0] + '）：');
        parts.push(lines.join('\n'));
      }
    } catch (e) {}
    try {
      const rawKey = (ctx.settings.data && ctx.settings.data.ai && ctx.settings.data.ai.apiKey) || '';
      parts.push('API Key 存储：' + (String(rawKey).indexOf('enc:') === 0 ? 'safeStorage 加密' : '未加密'));
    } catch (e) {}
    const ctxText = parts.join('\n');
    // 未配置 AI Key / 未就绪：回退为本地环境报告，避免硬失败（诊断入口任何状态下都可用）
    if (!ctx.ai.apiReady) {
      return { text: '（AI 未配置或未就绪，以下为本地环境报告）\n\n' + ctxText + '\n\n提示：到「设置」配置 AI 服务商与 Key 后，再点「AI 诊断」可获得 AI 分析的修复建议；当前可直接用「环境自检」查看关键项。' };
    }
    try {
      const r2 = await ctx.ai.chat({
        system: '你是 NovelStudio（墨引）桌面应用的环境诊断助手。根据用户提供的运行环境信息，用简体中文分条回答：1) 问题点（如有）；2) 可能原因；3) 可操作的修复步骤。面向非技术用户，简洁。',
        prompt: '请诊断以下运行环境，并给出修复建议：\n\n' + ctxText,
        temperature: 0.3,
        maxTokens: 1200,
      });
      return { text: (r2 && r2.text) || '(AI 未返回内容)' };
    } catch (e) {
      // AI 调用失败（网络/Key 无效/超限）也回退为本地报告 + 错误说明
      return { text: '（AI 分析失败：' + e.message + '）\n\n' + ctxText + '\n\n提示：请检查 AI 服务商配置与网络，或先用「环境自检」。' };
    }
  });

  // —— 内置 OTA 升级 ——
  handle('quality:check', (p) => require('../quality/check.js').checkChapter(p || {}));
  handle('update:check', async (p) => ctx.updater.check(!!(p && p.force)));
  handle('update:download', async () => {
    const r = await ctx.updater.download((pr) => broadcast('update:progress', pr));
    return { file: r.file, size: r.size };
  });
  handle('update:install', (p) => ctx.updater.runInstaller(p && p.file, { relaunch: true }));
  handle('update:openRelease', async (p) => {
    const url = (p && p.url) || 'https://github.com/jianbaobao/NovelStudio/releases/latest';
    await shell.openExternal(url);
    return true;
  });
  handle('update:openFolder', () => {
    shell.openPath(ctx.updater.installDirHint());
    return true;
  });
  handle('settings:set', (patch) => { ctx.settings.patch(patch); send('settings:changed', ctx.settings.get()); return ctx.settings.get(); });
  handle('settings:reset', () => ctx.settings.reset());

  // 设置导出 / 导入（换电脑时不用重新填一遍 API Key 和选择器）
  handle('settings:export', async () => {
    const r = await dialog.showSaveDialog(mainWindow, {
      title: '导出设置',
      defaultPath: path.join(app.getPath('documents'), '墨引设置-' + new Date().toISOString().slice(0, 10) + '.json'),
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (r.canceled || !r.filePath) return { saved: false };
    const raw = ctx.settings.get();
    // 导出默认带上密钥（用户自己导出的文件），但明确标注
    const out = JSON.parse(JSON.stringify(raw));
    out.__note = '这是墨引的设置导出文件，包含 API Key，请勿外传';
    fs.writeFileSync(r.filePath, JSON.stringify(out, null, 2), 'utf8');
    return { saved: true, file: r.filePath };
  });

  handle('settings:import', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '导入设置',
      filters: [{ name: 'JSON', extensions: ['json'] }],
      properties: ['openFile'],
    });
    if (r.canceled || !r.filePaths.length) return { imported: false };
    const text = fs.readFileSync(r.filePaths[0], 'utf8');
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error('文件不是合法的 JSON'); }
    if (!data || typeof data !== 'object') throw new Error('文件内容不是设置对象');
    delete data.__note;
    ctx.settings.patch(data);
    send('settings:changed', ctx.settings.get());
    return { imported: true, engine: data.engine || null };
  });

  handle('project:list', () => ctx.projects.list());
  handle('project:create', (p) => ctx.projects.create(p && p.name));
  handle('project:get', (id) => ctx.projects.get(id));
  handle('project:update', (p) => ctx.projects.update(p.id, p.patch));
  handle('project:remove', (id) => { ctx.projects.remove(id); return true; });
  handle('project:export', (p) => {
    const proj = ctx.projects.get(p && p.id);
    if (!proj) throw new Error('作品不存在');
    const safe = (s) => String(s || '').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 60) || '未命名';
    const bookName = safe(proj.meta.title || proj.name);
    const dir = path.join(ctx.dir, 'exports', bookName);
    fs.mkdirSync(dir, { recursive: true });
    const chapters = proj.chapters.slice().sort((a, b) => a.index - b.index);
    for (const c of chapters) {
      const fname = String(c.index).padStart(3, '0') + '_' + safe(c.title || ('第' + c.index + '章')) + '.txt';
      fs.writeFileSync(path.join(dir, fname), String(c.content || ''), 'utf8');
    }
    const merged = chapters.map((c) => '第' + c.index + '章 ' + (c.title || '') + '\n\n' + String(c.content || '')).join('\n\n\n');
    fs.writeFileSync(path.join(dir, bookName + '_全文.txt'), merged, 'utf8');
    ctx.logger.ok('export', '导出 ' + chapters.length + ' 章到 ' + dir);
    return { dir: dir, count: chapters.length };
  });
  handle('app:openPath', (p) => { if (p) shell.openPath(p); return true; });

  handle('job:create', (spec) => { const j = ctx.runner.create(spec); ctx.settings.patch({ ui: { lastProjectId: spec.projectId } }); return ctx.runner.serialize(j); });
  handle('job:list', () => ctx.runner.list());
  handle('job:cancel', (id) => ctx.runner.cancel(id));
  handle('job:forceStop', (id) => ctx.runner.forceCancel(id));

  handle('browser:open', async (p) => {
    const site = p.site || 'browse';
    let url = p.url || 'about:blank';
    if (site === 'fanqie') url = ctx.settings.get('sites.fanqie.baseUrl') + ctx.settings.get('sites.fanqie.loginPath');
    if (site === 'qimao') url = ctx.settings.get('sites.qimao.baseUrl') + ctx.settings.get('sites.qimao.loginPath');
    const tab = browser.create({ url, site, partition: 'persist:' + site, title: site });
    return { id: tab.id };
  });
  handle('browser:activate', (id) => { browser.activate(id); return true; });
  handle('browser:close', (id) => { browser.close(id); return true; });
  handle('browser:navigate', (url) => { browser.navigate(url); return true; });
  handle('browser:reload', () => { browser.reload(); return true; });
  handle('browser:back', () => { browser.goBack(); return true; });
  handle('browser:forward', () => { browser.goForward(); return true; });
  handle('browser:visible', (v) => { browser.setVisible(v); return true; });
  handle('browser:bounds', (rect) => { browser.setBounds(rect); return true; });
  handle('browser:state', () => browser.state());
  handle('browser:devtools', () => { browser.devtools(); return true; });

  // —— 站点配置 / 选择器录制 ——
  handle('site:state', () => ctx.settings.get('sites'));
  handle('site:save', (p) => {
    const patch = { sites: {} };
    patch.sites[p.site] = p.cfg || {};
    ctx.settings.patch(patch);
    broadcast('settings:changed', ctx.settings.get());
    return ctx.settings.get('sites.' + p.site);
  });
  handle('site:open', async (p) => {
    const tab = await ensureSiteTab(p.site, p.path);
    return { id: tab.id, url: tab.view.webContents.getURL() };
  });
  handle('site:pick', async (p) => {
    const tab = await ensureSiteTab(p.site);
    browser.activate(tab.id);
    browser.setVisible(true);
    await new Promise(r => setTimeout(r, 250));
    const res = await pickElement(tab.view.webContents);
    if (res && res.ok) {
      ctx.logger.info('picker', '录制选择器 ' + p.kind + ' => ' + res.selector);
    }
    return res;
  });
  handle('site:cancelPick', async () => {
    const tab = browser.active();
    if (!tab) return false;
    try { return await tab.view.webContents.executeJavaScript('(function(){ if (window.__nsPicker) { window.__nsPicker.cancel(); return true; } return false; })()', true); }
    catch (e) { return false; }
  });
  handle('site:test', async (p) => {
    const tab = await ensureSiteTab(p.site);
    if (!p.selector) return { ok: false, reason: '选择器为空' };
    const cdp = new Cdp(tab.view.webContents, ctx.logger);
    const info = await locate(cdp, p.kind, p.selector);
    if (info && info.ok) {
      await flashElement(tab.view.webContents, p.selector, 1600);
      return { ok: true, why: info.why, tag: info.tag, text: info.text };
    }
    return { ok: false, reason: '未匹配到元素' };
  });

  /** 导入/删除后不阻塞返回：索引在后台异步重建，进度通过 db:progress 推给界面 */
  const kickIndex = () => {
    if (ctx.training._building) return;
    ctx.training.buildIndexAsync({ onProgress: (p) => broadcast('db:progress', p) })
      .then(() => broadcast('db:progress', { done: true }))
      .catch((e) => ctx.logger.warn('db', '索引重建失败：' + e.message));
  };
  // —— 页面分析：把当前浏览器页面的可交互元素 dump 成 JSON + 截图，便于适配新平台 ——
  // 清理平台草稿箱里的测试草稿（只删关键词命中的）
  handle('platform:cleanDrafts', async (payload) => {
    const tab = browser.active && browser.active();
    if (!tab) throw new Error('没有打开的浏览器标签');
    const cfg = ctx.settings.get('sites.' + tab.site, null);
    if (!cfg) throw new Error('未配置平台：' + tab.site);
    const Cdp = require('../browser/cdp.js').Cdp;
    const SiteDriver = require('../sites/driver.js').SiteDriver;
    const cdp = new Cdp(tab.view.webContents, ctx.logger);
    const drv = new SiteDriver({ cdp: cdp, site: tab.site, cfg: cfg, settings: ctx.settings, logger: ctx.logger });
    const words = (payload && payload.keywords) || ['墨引自检', '未命名草稿', '测试'];
    // 清理草稿要先进入这本书的章节页：把书名喂给 driver，否则它只能从空白开始硬找
    const p = payload && payload.projectId ? ctx.projects.get(payload.projectId) : null;
    const title = (payload && payload.title) ||
      (p && ((p.run && p.run.platformTitle) || p.name)) || '';
    if (title) drv.lastMeta = { title: title };
    const res = await drv.cleanDrafts(words);
    return res;
  });

  // 一键重传：只挑失败的章节重新上传
  handle('publish:retryFailed', async (payload) => {
    const pid = payload && payload.projectId;
    const p = pid ? ctx.projects.get(pid) : null;
    if (!p) throw new Error('请先选择作品');
    const failed = (p.chapters || []).filter(function (c) {
      return c && c.content && (c.status === 'failed' || (c.error && c.status !== 'published'));
    });
    if (!failed.length) return { count: 0, job: null };
    // 注意：deps 是 bootstrap() 里的局部变量，IPC 处理器作用域里只能用模块级的 ctx
    const job = ctx.runner.create({
      type: 'publish',
      projectId: pid,
      platform: (payload && payload.platform) || (p.run && p.run.platform) || 'fanqie',
      chaptersPerRun: failed.length,
      onlyFailed: true,
      createBook: false,
      fillBookMeta: false,
      // 正文写入方式沿用项目设置（默认复制粘贴，不再逐字打字）
      bodyMode: (p.run && p.run.bodyMode) || 'paste',
      typingSpeed: (p.run && p.run.typingSpeed) || 1.8,
    });
    return { count: failed.length, job: ctx.runner.serialize(job) };
  });

  // 续传状态：上次没传完的章节（界面上的「继续上次」按钮用）
  handle('publish:resumeState', async () => {
    const r = ctx.runner.pendingResume();
    if (!r) return { has: false };
    const p = ctx.projects.get(r.projectId);
    const name = p ? ((p.run && p.run.platformTitle) || p.name) : '';
    return { has: true, projectId: r.projectId, platform: r.platform, platformTitle: r.platformTitle || name, remaining: r.remaining, total: r.total, updatedAt: r.updatedAt };
  });
  // 清掉续传记录（用户手动放弃时）
  handle('publish:clearResume', async () => ({ cleared: ctx.runner.clearResume() }));
  // 接着上次传：记一个 resume 任务，只处理续传文件里的章节
  handle('publish:resume', async (payload) => {
    const r = ctx.runner.pendingResume();
    if (!r) throw new Error('没有需要续传的章节');
    const p = ctx.projects.get(r.projectId);
    if (!p) throw new Error('续传的作品已不存在');
    const job = ctx.runner.create({
      type: 'publish',
      projectId: r.projectId,
      platform: (payload && payload.platform) || r.platform || 'fanqie',
      chaptersPerRun: r.remaining.length,
      resume: true,
      createBook: false,
      fillBookMeta: false,
      bodyMode: r.bodyMode || (p.run && p.run.bodyMode) || 'paste',
      platformTitle: r.platformTitle || '',
    });
    return { count: r.remaining.length, job: ctx.runner.serialize(job) };
  });
  // 平台章节进度：自动识别是否已传到最新章节
  handle('site:progress', async (payload) => {
    const pid = payload && payload.projectId;
    const p = pid ? ctx.projects.get(pid) : null;
    const tab = browser.active && browser.active();
    if (!tab) throw new Error('没有打开的浏览器标签');
    const cfg = ctx.settings.get('sites.' + tab.site, null);
    if (!cfg) throw new Error('未配置平台：' + tab.site);
    const Cdp = require('../browser/cdp.js').Cdp;
    const SiteDriver = require('../sites/driver.js').SiteDriver;
    const cdp = new Cdp(tab.view.webContents, ctx.logger);
    const drv = new SiteDriver({ cdp: cdp, site: tab.site, cfg: cfg, settings: ctx.settings, logger: ctx.logger });
    const title = p ? ((p.run && p.run.platformTitle) || p.name) : '';
    if (title) drv.lastMeta = { title: title };
    if (!(await drv.onChapterManage().catch(function () { return false; }))) {
      if (!(await drv.openBook({ title: title }, {}).catch(function () { return false; }))) {
        throw new Error('没能进入章节管理页');
      }
    }
    const prog = await drv.platformProgress();
    const localMax = p ? (p.chapters || []).reduce(function (mm, c) { return c && c.content ? Math.max(mm, Number(c.index) || 0) : mm; }, 0) : 0;
    return { platform: prog, localMax: localMax, gap: Math.max(0, localMax - Number((prog && prog.maxIndex) || 0)) };
  });

  // 校准平台状态：拿后台真实章节列表，把本地「已发布」纠正成实际情况
  handle('publish:syncStatus', async (payload) => {
    const pid = payload && payload.projectId;
    const p = pid ? ctx.projects.get(pid) : null;
    if (!p) throw new Error('请先选择作品');
    const drv = await getDriver(pid, (payload && payload.platform) || 'fanqie', null);
    // 先进到这本书的章节页（拿书号 + 拿到状态文案），再读后台列表
    if (!(await drv.onChapterManage().catch(function () { return false; }))) {
      await drv.openBook({ title: (p.run && p.run.platformTitle) || p.name }, {}).catch(function () { return false; });
      await new Promise(function (r) { setTimeout(r, 1500); });
    }
    const snap = await drv.platformChapters();
    if (!snap || !Array.isArray(snap.items)) throw new Error('读不到后台章节列表');
    const domStatus = await drv.cdp.eval('(function(){var o={};var trs=document.querySelectorAll("tr");' +
      'for(var i=0;i<trs.length;i++){var t=(trs[i].innerText||"").replace(/\\s+/g," ").trim();' +
      'var m=t.match(/第\\s*(\\d+)\\s*章/); if(!m) continue;' +
      'var st=(t.match(/(已发布|审核中|待发布|草稿|审核未通过|已下架)/)||[])[1]||""; if(st) o[m[1]]=st;} return o;})()').catch(function () { return {}; });
    const onPlatform = new Set();
    const wordOf = {};
    for (const it of snap.items) {
      const no = Number(it.chapterNo) || 0;
      if (no) { onPlatform.add(no); wordOf[no] = Number(it.words) || 0; }
    }
    // 平台上有这一章但字数是 0 → 正文根本没存进去，等同于没传
    const emptyOnPlatform = function (no) { return onPlatform.has(no) && !wordOf[no]; };
    const changes = [];
    for (const c of (p.chapters || [])) {
      if (!c || !c.content) continue;
      const idx = Number(c.index) || 0;
      const has = onPlatform.has(idx) && !emptyOnPlatform(idx);
      const st = domStatus[String(idx)] || (has ? '待发布' : '');
      if (has && c.status !== 'published') {
        ctx.projects.upsertChapter(pid, { index: idx, status: 'published', platformStatus: st, publishedAt: c.publishedAt || Date.now(), publishMode: 'adopted' });
        changes.push({ index: idx, from: c.status, to: 'published', platformStatus: st });
      } else if (!has && c.status === 'published') {
        const why = onPlatform.has(idx) ? '平台上这一章是 0 字（正文没存进去）' : '平台上没有这一章（已校准）';
        ctx.projects.upsertChapter(pid, { index: idx, status: 'written', platformStatus: onPlatform.has(idx) ? 'empty' : 'missing', error: why });
        changes.push({ index: idx, from: 'published', to: 'written', platformStatus: onPlatform.has(idx) ? 'empty' : 'missing' });
        if (onPlatform.has(idx)) changes[changes.length - 1].words = 0;
      } else if (has) {
        ctx.projects.upsertChapter(pid, { index: idx, platformStatus: st });
      }
    }
    return { platformTotal: snap.total, platformItems: snap.items.length, localTotal: (p.chapters || []).length, changes: changes, statusMap: domStatus };
  });

  // 随机抽卡：给「方向与思路」抽一组题材/身份/钩子/冲突/语气
  handle('ai:gacha', async () => require('../ai/gacha.js').draw());

  // 失败章节统计（界面上的角标用）
  handle('publish:failedCount', async (payload) => {
    const pid = payload && payload.projectId;
    const p = pid ? ctx.projects.get(pid) : null;
    if (!p) return { failed: 0, total: 0, published: 0 };
    const list = p.chapters || [];
    return {
      failed: list.filter(function (c) { return c && c.status === 'failed'; }).length,
      total: list.length,
      published: list.filter(function (c) { return c && c.status === 'published'; }).length,
      pending: list.filter(function (c) { return c && c.content && c.status !== 'published'; }).length,
    };
  });

  // 后台运行开关
  handle('app:background', async (payload) => {
    if (payload && typeof payload.enabled === 'boolean') {
      ctx.settings.patch({ ui: { background: payload.enabled } });
      if (payload.enabled) { ensureTray(); }
      else if (tray) { try { tray.destroy(); } catch (e) {} tray = null; }
    }
    return { enabled: backgroundEnabled(), hasTray: !!tray };
  });

  // 语音指令解析（解析逻辑在 util/voicecmd.js，纯函数，可单测）
  handle('voice:parse', async (payload) => {
    const v = require('../util/voicecmd.js');
    return v.parseCommand(payload && payload.text);
  });
  handle('voice:help', async () => {
    const v = require('../util/voicecmd.js');
    return { text: '可以说：' + v.HELP_TEXT };
  });

  handle('browser:analyze', async () => {
    const tab = browser.active && browser.active();
    if (!tab) throw new Error('没有打开的浏览器标签');
    const wc = tab.view.webContents;
    const { DUMP_SCRIPT } = require('../debug/dump.js');
    const dump = await wc.executeJavaScript(DUMP_SCRIPT);
    const dir = path.join(ctx.dir, 'probe');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const jsonFile = path.join(dir, 'page-' + stamp + '.json');
    fs.writeFileSync(jsonFile, JSON.stringify({
      at: new Date().toISOString(),
      site: tab.site,
      url: wc.getURL(),
      dump: dump,
    }, null, 2));
    let shot = '';
    try {
      const img = await wc.capturePage();
      shot = path.join(dir, 'page-' + stamp + '.png');
      fs.writeFileSync(shot, img.toPNG());
    } catch (e) {}
    // 再跑一次系统 OCR：DOM 抓不到的东西（canvas/加密类名）靠这个
    let ocr = null;
    try {
      const vision = require('../browser/vision.js');
      const page = await vision.ocrPage(wc);
      ocr = page.lines;
      fs.writeFileSync(jsonFile.replace(/\.json$/, '-ocr.json'), JSON.stringify({ lang: page.lang, scale: page.scale, lines: page.lines }, null, 2));
    } catch (e) { ocr = { error: e.message }; }
    return { file: jsonFile, shot: shot, href: wc.getURL(), fields: dump.fields.length, clicks: dump.clicks.length, ocrLines: Array.isArray(ocr) ? ocr.length : 0 };
  });

  // —— 录制 / 回放上传流程（不再靠猜选择器）——
  let macroRec = null;
  handle('macro:start', async () => {
    const tab = browser.active && browser.active();
    if (!tab) throw new Error('没有打开的浏览器标签');
    const macro = require('../sites/macro.js');
    await macro.startRecording(tab.view.webContents);
    macroRec = { site: tab.site, at: Date.now() };
    return { ok: true, site: tab.site };
  });
  handle('macro:stop', async () => {
    const tab = browser.active && browser.active();
    if (!tab) throw new Error('没有打开的浏览器标签');
    const macro = require('../sites/macro.js');
    const events = await macro.stopRecording(tab.view.webContents);
    const steps = macro.compress(events);
    const site = (macroRec && macroRec.site) || tab.site || 'custom';
    const dir = path.join(ctx.dir, 'macros');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, site + '.json');
    fs.writeFileSync(file, JSON.stringify({ site: site, at: Date.now(), steps: steps }, null, 2));
    macroRec = null;
    return { file: file, steps: steps.length };
  });
  handle('macro:info', () => {
    const dir = path.join(ctx.dir, 'macros');
    const out = [];
    try {
      fs.readdirSync(dir).forEach(function (f) {
        if (!f.endsWith('.json')) return;
        const j = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        out.push({ file: path.join(dir, f), site: j.site, steps: (j.steps || []).length, at: j.at });
      });
    } catch (e) {}
    return out;
  });
  handle('macro:run', async (payload) => {
    const tab = browser.active && browser.active();
    if (!tab) throw new Error('没有打开的浏览器标签');
    const macro = require('../sites/macro.js');
    const site = (payload && payload.site) || tab.site || 'custom';
    const file = path.join(ctx.dir, 'macros', site + '.json');
    if (!fs.existsSync(file)) throw new Error('还没有录制过这个平台的流程');
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    const out = [];
    const res = await macro.replay(tab.view.webContents, j.steps, function (e) { out.push(e); send('job:event', { jobId: 'macro', event: e }); });
    return { steps: res.total, ok: res.ok, log: out.slice(-10) };
  });

  handle('db:list', () => ctx.training.list());
  handle('db:stats', () => ctx.training.ensureIndexManifest());
  handle('db:import', async () => {
    const res = await dialog.showOpenDialog(dbWindow || mainWindow, {
      title: '导入训练素材',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '文本素材', extensions: ['txt', 'md', 'markdown', 'json', 'csv'] }],
    });
    if (res.canceled) return [];
    const out = res.filePaths.map(fp => {
      const info = readAnyText(fp);
      return ctx.training.importText({ name: path.basename(fp), content: info.text, source: fp, bytes: info.bytes, encoding: info.encoding });
    });
    kickIndex();
    return Promise.all(out);
  });
  handle('db:importPaths', (paths) => {
    const out = [];
    for (const fp of paths || []) {
      try {
        const info = readAnyText(fp);
        out.push(ctx.training.importText({ name: path.basename(fp), content: info.text, source: fp, bytes: info.bytes, encoding: info.encoding }));
      } catch (e) { ctx.logger.warn('db', '导入失败 ' + fp + '：' + e.message); }
    }
    kickIndex();
    return Promise.all(out);
  });
  handle('db:importSamples', () => {
    const dir = path.join(APP_ROOT, 'samples');
    if (!fs.existsSync(dir)) return [];
    const out = [];
    for (const name of fs.readdirSync(dir)) {
      if (!/\.(txt|md)$/i.test(name)) continue;
      try {
        const fp = path.join(dir, name);
        const info = readAnyText(fp);
        out.push(ctx.training.importText({ name: name, content: info.text, source: fp, bytes: info.bytes, encoding: info.encoding }));
      } catch (e) { ctx.logger.warn('db', '示例素材导入失败 ' + name + '：' + e.message); }
    }
    return Promise.all(out);
  });

  handle('db:analyze', async (id) => {
    const doc = await ctx.training.analyzeWithAI(id, ctx.ai);
    return doc;
  });
  handle('db:analyzeAll', async () => {
    const list = (await ctx.training.list()).filter(d => d.engine !== 'api');
    const done = [];
    for (const d of list) {
      try { done.push(await ctx.training.analyzeWithAI(d.id, ctx.ai)); } catch (e) { ctx.logger.warn('db', '分析失败：' + e.message); }
    }
    return done;
  });
  handle('db:remove', async (id) => { await ctx.training.remove(id); kickIndex(); return true; });
  handle('db:search', (q) => ctx.training.search(q.query, { k: q.k || 10, category: q.category }));
  handle('db:reindex', async () => {
    await ctx.training.buildIndexAsync({ onProgress: (p) => broadcast('db:progress', p) });
    broadcast('db:progress', { done: true });
    return ctx.training.ensureIndexManifest();
  });
  handle('db:chunks', (id) => ctx.training.chunks(id));

  // —— 外部知识库（只读挂载）——
  handle('kb:roots', () => ctx.knowledge.listRoots());
  handle('kb:add', async () => {
    const res = await dialog.showOpenDialog(dbWindow || mainWindow, { title: '挂载知识库目录（只读）', properties: ['openDirectory'] });
    if (res.canceled || !res.filePaths.length) return null;
    const root = ctx.knowledge.addRoot(res.filePaths[0]);
    broadcast('kb:changed', {});
    return root;
  });
  handle('kb:addPath', (p) => {
    const root = ctx.knowledge.addRoot(p.path, p.name);
    broadcast('kb:changed', {});
    return root;
  });
  handle('kb:remove', async (id) => { await ctx.knowledge.removeRoot(id); broadcast('kb:changed', {}); return true; });
  handle('kb:scan', async (p) => {
    const res = await ctx.knowledge.scan({ onProgress: (pr) => broadcast('kb:progress', pr) });
    broadcast('kb:changed', {});
    return res;
  });
  handle('kb:search', (p) => ctx.knowledge.search(p.query, { k: p.k || 20, category: p.category }));
  handle('kb:snippets', (p) => ctx.knowledge.snippets(p.id, p.query, p.maxChars));
  handle('kb:stats', () => ctx.knowledge.stats());
  handle('kb:list', (p) => ctx.knowledge.list(p || {}));
  handle('kb:open', (p) => { if (p && p.abs) shell.showItemInFolder(p.abs); return true; });

  handle('db:openWindow', () => { createDbWindow(); return true; });
  handle('app:openExternal', (url) => { shell.openExternal(url); return true; });
  handle('app:logs', () => ctx.logger.tail(200));
  handle('cover:pick', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: '选择封面图片（建议 600×800 的 jpg/png）',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    });
    if (!r || r.canceled || !r.filePaths || !r.filePaths[0]) return { ok: false };
    const f = r.filePaths[0];
    ctx.settings.patch({ publish: Object.assign({}, ctx.settings.get('publish'), { cover: f }) });
    return { ok: true, file: f };
  });
  // 导出当前任务日志到 dataDir/logs/job-<时间>.txt，方便把日志发给别人排查
  handle('diag:exportLog', async (p) => {
    const text = String((p && p.text) || '');
    const dir = path.join(ctx.dir, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const file = path.join(dir, 'job-' + stamp + '.txt');
    const head = [
      '墨引 · AI 小说工坊 任务日志',
      '时间：' + new Date().toLocaleString('zh-CN'),
      '版本：' + app.getVersion(),
      '系统：' + process.platform + ' ' + process.arch + ' · Electron ' + process.versions.electron,
      '数据目录：' + ctx.dir,
      '————————————————————————————',
      '',
    ].join(String.fromCharCode(10));
    fs.writeFileSync(file, head + text, 'utf8');
    shell.showItemInFolder(file);
    return { file: file, bytes: Buffer.byteLength(text, 'utf8') };
  });

  // 环境自检：把"能不能正常干活"的关键前置条件一次查清楚
  handle('diag:run', async () => {
    const out = [];
    const add = (name, ok, detail) => out.push({ name: name, ok: !!ok, detail: String(detail || '') });
    const fsx = require('fs');
    const osx = require('os');

    // 1) 数据目录可写
    try {
      const probe = path.join(ctx.dir, '.diag');
      fsx.writeFileSync(probe, String(Date.now()));
      fsx.unlinkSync(probe);
      add('数据目录可写', true, ctx.dir);
    } catch (e) { add('数据目录可写', false, e.message); }

    // 2) 设置文件
    try {
      const s = ctx.settings.get();
      add('配置文件正常', !!(s && s.ai), '服务商 ' + ((s.ai && s.ai.provider) || '-'));
    } catch (e) { add('配置文件正常', false, e.message); }

    // 3) AI 配置完整性（不实际请求，避免花钱）
    try {
      const prov = await (ctx.ai.current && ctx.ai.current());
      const ok = !!(prov && prov.baseUrl && prov.model && (prov.hasKey || prov.protocol === 'offline' || /ollama|localhost|127.0.0.1/.test(String(prov.baseUrl))));
      add('AI 服务配置', ok, prov ? (prov.name + ' · ' + prov.model + (ok ? '' : '（缺 Key 或地址，将走离线引擎）')) : '未配置');
    } catch (e) { add('AI 服务配置', false, e.message); }

    // 4) 训练库
    try {
      const docs = (await ctx.training.list()) || [];
      add('训练数据库', true, docs.length + ' 篇素材');
    } catch (e) { add('训练数据库', false, e.message); }

    // 5) 知识库挂载
    try {
      const roots = (ctx.knowledge && ctx.knowledge.listRoots && (await ctx.knowledge.listRoots())) || [];
      add('知识库挂载', true, roots.length + ' 个目录');
    } catch (e) { add('知识库挂载', false, e.message); }

    // 6) 浏览器标签
    try {
      const st = browser.state();
      add('内置浏览器', true, ((st && st.tabs) || []).length + ' 个标签');
    } catch (e) { add('内置浏览器', false, e.message); }

    // 7) OCR（视觉兜底）
    try {
      if (process.platform !== 'win32') { add('OCR 视觉兜底', true, '当前系统不支持，已自动跳过（不影响 DOM 方案）'); }
      else {
        const sp = require('../debug/ocrscript.js').scriptPath();
        add('OCR 视觉兜底', fsx.existsSync(sp), sp);
      }
    } catch (e) { add('OCR 视觉兜底', false, e.message); }

    // 8) 磁盘剩余空间
    try {
      const st2 = fsx.statfsSync ? fsx.statfsSync(ctx.dir) : null;
      if (st2) {
        const gb = (st2.bavail * st2.bsize) / (1024 * 1024 * 1024);
        add('磁盘剩余空间', gb > 1, gb.toFixed(1) + ' GB');
      } else { add('磁盘剩余空间', true, '系统不支持查询，跳过'); }
    } catch (e) { add('磁盘剩余空间', true, '查询失败，跳过'); }

    // 9) 封面配置
    try {
      const cover = ctx.settings.get('publish.cover', '');
      if (!cover) add('封面图片', true, '未配置（建书时会跳过封面）');
      else add('封面图片', fsx.existsSync(cover), cover);
    } catch (e) { add('封面图片', false, e.message); }

    return { at: Date.now(), items: out, okCount: out.filter(function (i) { return i.ok; }).length, total: out.length };
  });

  handle('app:dataDir', () => ctx.dir);
  handle('app:openDataDir', () => { shell.openPath(ctx.dir); return tinytrue; });
  handle('app:quit', () => { isQuitting = true; setTimeout(() => app.quit(), 400); return true; });

  // —— 内置 agent：对话 / 工具调用循环 ——
  if (ctx && ctx.agent) {
    handle('agent:run', (p) => ctx.agent.run({ task: p && p.task, maxSteps: (p && p.maxSteps) || 12 }));
    handle('agent:chat', (p) => ctx.agent.chat({ messages: (p && p.messages) || [] }));
    handle('agent:cancel', () => { ctx.agent.cancel(); return true; });
  }

  // —— 全局 AI 浮窗 ——
  // —— 浮窗紧凑模式：只显示标题栏（拖拽条），展开时恢复 ——
  let floatExpandedHeight = 0;
  handle('float:setCompact', (p) => {
    const compact = !!(p && p.compact);
    if (floatWindow && !floatWindow.isDestroyed()) {
      try {
        const b = floatWindow.getBounds();
        if (compact) {
          floatExpandedHeight = b.height;
          floatWindow.setMinimumSize(300, 40);   // 放低最小高度，允许缩到标题栏（否则被 minHeight 360 钳制）
          floatWindow.setBounds({ x: b.x, y: b.y, width: b.width, height: 44 }, false);
          floatWindow.setResizable(false);
        } else {
          const h = floatExpandedHeight > 100 ? floatExpandedHeight : 560;
          floatWindow.setMinimumSize(300, 360);  // 恢复
          floatWindow.setBounds({ x: b.x, y: b.y, width: b.width, height: h }, false);
          floatWindow.setResizable(true);
        }
      } catch (e) {}
    }
    return { compact: compact };
  });
  handle('float:show', () => { showFloatWindow(); return true; });
  handle('float:toggle', () => { toggleFloatWindow(); return true; });
  handle('float:hide', () => { if (floatWindow && !floatWindow.isDestroyed()) floatWindow.hide(); return true; });
  handle('float:isOpen', () => !!(floatWindow && !floatWindow.isDestroyed() && floatWindow.isVisible()));

  // —— 自动把内核能力暴露为 IPC 通道 kernel:list / kernel:approvals / kernel:resolveApproval / kernel:call:<id> ——
  // —— 控制中心：kernel:policy / kernel:setAiEnabled / kernel:setEnabled / kernel:setDanger ——
  (function exposeKernelChannels() {
    if (!ctx || !ctx.kernel) return;
    const k = ctx.kernel;
    handle('kernel:list', () => k.list());
    handle('kernel:approvals', () => k.approvals);
    handle('kernel:resolveApproval', (p) => k.resolveApproval(p && p.id, p && p.approved, p && p.note));
    // AI 全局控制中心
    handle('kernel:policy', () => k.policy());
    handle('kernel:setAiEnabled', (p) => k.setAiEnabled(p && p.enabled));
    handle('kernel:setEnabled', (p) => k.setEnabled(p && p.id, p && p.enabled));
    handle('kernel:setDanger', (p) => k.setDanger(p && p.id, p && p.danger));
    k.list().forEach(function (cap) {
      const ch = 'kernel:call:' + (cap.id || '').replace(/:/g, '_');
      handle(ch, async (args) => {
        const cap2 = k.get(cap.id);
        if (!cap2) throw new Error('能力不存在：' + cap.id);
        return k.call(cap.id, args || {}, { onEvent: undefined });
      });
    });
  })();
}

function tinytrue(){ return true; }

// 兼容性：默认关闭硬件加速。内置浏览器是 WebContentsView，纯软件合成足够流畅，
// 但能避免部分显卡驱动 / 远程桌面 / 网络盘启动场景下 GPU 进程拉起失败导致的闪退。
// 需要硬件加速时设置环境变量 NS_ENABLE_GPU=1。
// 隔离运行（测试/多实例）时把 Chromium 的缓存与登录态也放到 NS_DATA_DIR 下，
// 避免多个实例共用默认 userData 导致 "Unable to move the cache" 之类的冲突。
if (process.env.NS_DATA_DIR) {
  try { app.setPath('userData', path.join(process.env.NS_DATA_DIR, '_chromium')); } catch (e) {}
}

if (process.env.NS_ENABLE_GPU !== '1') {
  app.disableHardwareAcceleration();
  app.commandLine.appendSwitch('disable-gpu-sandbox');
}

// 单实例锁：后台运行时不希望开第二个进程抢浏览器/数据库。
// 注意：E2E/自检/独立数据目录场景必须跳过——它们用的是临时 userData，
// 如果在这里抢锁，会和残留进程互相打架，导致整个测试进程直接 quit。
const isE2EArg = process.argv.some(function (a) {
  return /^--e2e/.test(String(a)) || /^--e2e-picker$/.test(String(a));
});
const skipLock = isE2EArg || !!process.env.NS_E2E || !!process.env.NS_E2E_PICKER ||
  !!process.env.NS_DATA_DIR || !!process.env.NS_REAL_PROBE || !!process.env.NS_BG_PROBE;
if (!skipLock) {
  const gotLock = (function () {
    try { return app.requestSingleInstanceLock(); } catch (e) { return true; }
  })();
  if (!gotLock) {
    app.quit();
  } else {
    app.on('second-instance', () => { try { showMainWindow(); } catch (e) {} });
  }
}

app.whenReady().then(async () => {
  nativeTheme.themeSource = 'dark';
  try { await bootstrap(); } catch (e) { if (ctx && ctx.logger) ctx.logger.error('boot', e.message); }
  registerIpc();
  createMainWindow();
  // 全局快捷键：随时唤起 / 收起 AI 浮窗（应用在前台或后台都能用）
  try {
    const ok = globalShortcut.register('CommandOrControl+Shift+A', () => { try { toggleFloatWindow(); } catch (e) {} });
    if (!ok) { /* 快捷键被占用则跳过，仍可用托盘/按钮 */ }
  } catch (e) {}
  if (backgroundEnabled() && !isE2EArg && !process.env.NS_E2E && !process.env.NS_BG_PROBE && process.env.NS_NO_TRAY !== '1') {
    ensureTray();
  }
  // 后台运行自检：关窗后进程应仍在、托盘应存在
  if (process.env.NS_BG_PROBE === '1') {
    (async () => {
      const rep = { at: Date.now(), steps: [] };
      const dirB = path.join(ctx.dir, 'probe');
      try { fs.mkdirSync(dirB, { recursive: true }); } catch (e) {}
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      try {
        rep.before = { windows: BrowserWindow.getAllWindows().length, hasTray: !!tray, bg: backgroundEnabled() };
        await wait(1500);
        try { mainWindow.close(); } catch (e) { rep.closeErr = e.message; }
        await wait(2500);
        rep.afterClose = {
          windows: BrowserWindow.getAllWindows().length,
          visible: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
          destroyed: !!(mainWindow && mainWindow.isDestroyed()),
          hasTray: !!tray,
          alive: true,
        };
        try { showMainWindow(); } catch (e) { rep.showErr = e.message; }
        await wait(1500);
        rep.afterShow = {
          windows: BrowserWindow.getAllWindows().length,
          visible: !!(mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible()),
        };
      } catch (e) { rep.error = e.message; }
      try { fs.writeFileSync(path.join(dirB, 'bg-probe.json'), JSON.stringify(rep, null, 2)); } catch (e) {}
      console.log('BG_PROBE ' + path.join(dirB, 'bg-probe.json'));
      setTimeout(() => { isQuitting = true; app.exit(0); }, 500);
    })();
    return;
  }

  // 自动续传：启动后如果有上次没传完的章节，自动接着传
  // 条件：开关打开 + 记录不超过 6 小时 + 在番茄审核时段（7:00-24:00）+ 作品还在
  if (process.env.NS_NO_AUTO_RESUME !== '1') {
    setTimeout(async function () {
      try {
        if (ctx.settings.get('publish.autoResume', true) === false) return;
        const r = ctx.runner.pendingResume();
        if (!r) return;
        if (Date.now() - (r.updatedAt || 0) > 6 * 3600 * 1000) { ctx.runner.clearResume(); return; }
        const hour = new Date().getHours();
        if (hour < 7 || hour >= 24) { ctx.logger.info('publish', '有未完成的发布（剩 ' + r.remaining.length + ' 章），现在不在审核时段，7 点后再续传'); return; }
        if (!ctx.projects.get(r.projectId)) { ctx.runner.clearResume(); return; }
        ctx.logger.info('publish', '自动续传：接着上传剩余 ' + r.remaining.length + ' 章');
        const job = ctx.runner.create({
          type: 'publish', projectId: r.projectId, platform: r.platform || 'fanqie',
          chaptersPerRun: r.remaining.length, resume: true, createBook: false, fillBookMeta: false,
          bodyMode: r.bodyMode || 'paste', platformTitle: r.platformTitle || '',
        });
        send('job:update', ctx.runner.serialize(job));
      } catch (e) { ctx.logger.warn('publish', '自动续传失败：' + e.message); }
    }, 20000);
  }

  // 一次性页面分析（走 e2e 已验证的启动路径，避免自定义 CLI 开关被 Chromium 吞掉）
  // 用法：NS_ANALYZE_URL=https://... electron . --e2e-picker
  if (process.env.NS_ANALYZE_URL) {
    require('../../tests/analyze.cjs').runAnalyze({
      app: app, ctx: ctx, browser: browser,
      url: process.env.NS_ANALYZE_URL,
      site: process.env.NS_ANALYZE_SITE || 'fanqie',
    }).catch(function (e) { console.log('ANALYZE_ERR ' + ((e && e.stack) || e)); setTimeout(function () { app.exit(2); }, 200); });
    return;
  }
  // 真机探针：用真实数据目录 + 真实平台，只做「进作品」这一步，不写任何内容
  // 用法：NS_REAL_PROBE=1 electron . （可加 NS_PROBE_TITLE=书名 / NS_PROBE_PROJECT=项目id）
  if (process.env.NS_REAL_PROBE) {
    const probeDir0 = path.join(ctx.dir, 'probe');
    let probeDone = false;
    // 硬超时：真机探针最多跑 150 秒，卡住也要留下现场
    const probeTimer = setTimeout(function () {
      if (probeDone) return;
      try {
        fs.mkdirSync(probeDir0, { recursive: true });
        fs.writeFileSync(path.join(probeDir0, 'real-probe-timeout.json'), JSON.stringify({ at: Date.now(), error: '超时（150s）' }, null, 2));
      } catch (e) {}
      console.log('REAL_PROBE_TIMEOUT');
      app.exit(5);
    }, Number(process.env.NS_PROBE_TIMEOUT_MS || 150000));
    if (probeTimer.unref) probeTimer.unref();
    (async () => {
      const out = { at: Date.now(), dataDir: ctx.dir, steps: [] };
      const dir = probeDir0;
      try { fs.mkdirSync(dir, { recursive: true }); } catch (e) {}

      // === 发布验证模式：完整走一次真实发布 → 回读章节列表 → 删除该章节 ===
      if (process.env.NS_PUBLISH_VERIFY === '1') {
        const rep = { at: Date.now(), steps: [] };
        const dirP = probeDir0;
        try { fs.mkdirSync(dirP, { recursive: true }); } catch (e) {}
        const S = function (o) { rep.steps.push(o); };
        try {
          const listP = ctx.projects.list() || [];
          const pidP = process.env.NS_PROBE_PROJECT || (listP[0] && listP[0].id);
          const projP = pidP ? ctx.projects.get(pidP) : null;
          const titleP = (projP && projP.meta && projP.meta.title) || '';
          rep.project = pidP; rep.book = titleP;
          const drvP = await getDriver(pidP, 'fanqie', function (e) { if (rep.steps.length < 400) rep.steps.push({ e: e.text, ms: Date.now() - rep.at }); });
          if (process.env.NS_DRIVER_MS && drvP.timeoutMs === undefined) { /* noop */ }
          await drvP.openBook({ title: titleP }, {});
          S({ step: 'openBook', url: drvP.cdp.wc.getURL() });
          await new Promise(function (r) { setTimeout(r, 2500); });
          const chTitle = process.env.NS_PROBE_CHAP_TITLE || '墨引自检待删';
          const ok = await drvP.ensureChapterEditor(1).catch(function (e) { S({ err: 'editor:' + e.message }); return false; });
          S({ step: 'ensureChapterEditor', ok: ok, url: drvP.cdp.wc.getURL() });
          if (!ok) throw new Error('未能进入章节编辑页');
          await new Promise(function (r) { setTimeout(r, 2500); });
          // 不重复正文（番茄校验「大段落重复」）
          const seeds2 = ['雨点砸在铁皮上','风从巷口灌进来','楼道里的灯忽明忽暗','他把外套挂在门后','桌上的茶水已经凉透',
            '远处传来汽笛声','墙上的钟走得很慢','她低头看了看掌心','窗外梧桐叶落了一地','厨房里水龙头没关紧',
            '旧木楼梯吱呀作响','窗台上的花早就枯了','街对面的招牌忽闪','她数着地砖的裂纹','他听见自己的心跳'];
          const acts2 = ['陆昭把手里的票根又看了一遍','沈砚没有立刻回答','他忽然停住脚步','她把信纸折了两折',
            '门外有人轻轻叩了三下','桌上的手机震了一下','楼梯拐角传来脚步声','窗玻璃上凝起一层雾',
            '他点燃一根烟又掐灭','她抬眼看了一下门口','隔壁传来压低的争吵','他随手翻了翻旧报纸'];
          let body = '';
          for (let si = 0; si < 80 && body.replace(/\\s/g, '').length < 1300; si++) {
            body += seeds2[(si * 7) % seeds2.length] + '，' + seeds2[(si * 11 + 3) % seeds2.length] + '，' +
              acts2[(si * 5) % acts2.length] + '，' + ['这一次他没有再犹豫','这一次她终于开了口','屋里的空气像是凝住了','答案其实早就写在纸上','他忽然明白了什么'][si % 5] + '。';
          }
          await drvP.fillChapterSerial(1);
          await drvP.fillChapterTitle(chTitle);
          const wrote = await drvP.fillBodyFast(body).catch(function () { return 0; });
          S({ step: 'fill', wrote: wrote, expect: body.replace(/\s/g, '').length });
          await new Promise(function (r) { setTimeout(r, 3000); });
          const pr = await drvP.publish({ title: chTitle, saveTimeoutMs: 25000, timeout: 60000 }).catch(function (e) { return { ok: false, err: e.message }; });
          S({ step: 'publish', result: pr, url: drvP.cdp.wc.getURL() });
          rep.pubAfterText = String(await drvP.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 800);
          rep.shot1 = await drvP.takeScreenshot(dirP, 'pubv-after-publish');
          await new Promise(function (r) { setTimeout(r, 4000); });
          // 回读章节列表
          const enc = encodeURIComponent(String(titleP));
          const bookId = (String(drvP.cdp.wc.getURL()).match(/chapter-manage\/(\d+)/) || [])[1] || '7714341335389457470';
          await drvP.go('https://fanqienovel.com/main/writer/chapter-manage/' + bookId + '&' + enc + '?type=1').catch(function (e) { S({ err: 'go:' + e.message }); });
          await new Promise(function (r) { setTimeout(r, 5000); });
          const listText = String(await drvP.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; }));
          rep.chapterListText = listText.slice(0, 1200);
          rep.chapterFound = listText.indexOf(chTitle) >= 0;
          S({ step: 'verify', found: rep.chapterFound });
          rep.shot2 = await drvP.takeScreenshot(dirP, 'pubv-list');
        } catch (e) { rep.error = e.message; }
        try { fs.writeFileSync(path.join(probeDir0, 'publish-verify.json'), JSON.stringify(rep, null, 2)); } catch (e) {}
        probeDone = true;
        console.log('PUBLISH_VERIFY ' + path.join(probeDir0, 'publish-verify.json'));
        setTimeout(function () { app.exit(0); }, 400);
        return;
      }




      // === 删除测试章节（复用草稿删除的弹层逻辑）===
      if (process.env.NS_CHAPTER_DELETE === '1') {
        const rep = { at: Date.now(), steps: [] };
        const S = function (o) { rep.steps.push(o); };
        try {
          const listD = ctx.projects.list() || [];
          const pidD = process.env.NS_PROBE_PROJECT || (listD[0] && listD[0].id);
          const projD = pidD ? ctx.projects.get(pidD) : null;
          const titleD = (projD && projD.meta && projD.meta.title) || '';
          const key = process.env.NS_PROBE_CHAP_TITLE || '墨引自检';
          const drvD = await getDriver(pidD, 'fanqie', function (e) { rep.steps.push({ e: e.text }); });
          await drvD.openBook({ title: titleD }, {});
          await new Promise(function (r) { setTimeout(r, 3500); });
          for (let round = 0; round < 4; round++) {
            const clicked = await drvD.cdp.eval('(function(k){' +
              'var trs=document.querySelectorAll("tr");' +
              'for(var i=0;i<trs.length;i++){var t=(trs[i].textContent||"").replace(/\\s+/g," ").trim();' +
              'if(t.indexOf(k)<0) continue;' +
              'var d=trs[i].querySelector(".tomato-delete,.icon-delete,[class*=delete]");' +
              'if(!d) return "no-icon"; d.click(); return "ok";} return "no-row";})(' + JSON.stringify(key) + ')').catch(function (e) { return 'ERR:' + e.message; });
            S({ round: round, click: clicked });
            if (clicked !== 'ok') break;
            await new Promise(function (r) { setTimeout(r, 2200); });
            // 弹层确认：完整指针事件序列（与草稿删除同法）
            const conf = await drvD.cdp.eval('(function(){' +
              'var ss=document.querySelectorAll("span,button"); var tg=null;' +
              'for(var i=0;i<ss.length;i++){var e=ss[i]; if(e.children.length) continue;' +
              'var t=(e.textContent||"").trim();' +
              'if(t!=="删除"&&t!=="确定"&&t!=="确认") continue;' +
              'var p=e,g=0,ok=false; while(p&&g<12){ if((p.textContent||"").indexOf("删除")>=0&&p!==e){ok=true;break;} p=p.parentElement; g++; }' +
              'if(ok) tg=e;}' +
              'if(!tg) return "";' +
              'var r=tg.getBoundingClientRect(); var cx=r.x+r.width/2, cy=r.y+r.height/2;' +
              '["pointerover","pointerenter","pointerdown","mousedown","pointerup","mouseup","click"].forEach(function(tp){' +
              'var ev=(tp.indexOf("pointer")===0)?new PointerEvent(tp,{bubbles:true,cancelable:true,clientX:cx,clientY:cy,pointerId:1,pointerType:"mouse",isPrimary:true}):new MouseEvent(tp,{bubbles:true,cancelable:true,clientX:cx,clientY:cy,button:0});' +
              'tg.dispatchEvent(ev);}); return (tg.textContent||"").trim();})()').catch(function (e) { return 'ERR:' + e.message; });
            S({ round: round, confirm: conf });
            await new Promise(function (r) { setTimeout(r, 3000); });
          }
          rep.finalText = String(await drvD.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 900);
          rep.shot = await drvD.takeScreenshot(probeDir0, 'chapter-deleted');
        } catch (e) { rep.error = e.message; }
        try { fs.writeFileSync(path.join(probeDir0, 'chapter-delete.json'), JSON.stringify(rep, null, 2)); } catch (e) {}
        probeDone = true;
        console.log('CHAPTER_DELETE');
        setTimeout(function () { app.exit(0); }, 400);
        return;
      }

      // === 发布设置面板诊断 ===
      if (process.env.NS_SETTING_DIAG === '1') {
        const rep = { at: Date.now(), steps: [] };
        try {
          const listS = ctx.projects.list() || [];
          const pidS = process.env.NS_PROBE_PROJECT || (listS[0] && listS[0].id);
          const projS = pidS ? ctx.projects.get(pidS) : null;
          const titleS = (projS && projS.meta && projS.meta.title) || '';
          const drvS = await getDriver(pidS, 'fanqie', function (e) { rep.steps.push(e.text); });
          await drvS.openBook({ title: titleS }, {});
          await new Promise(function (r) { setTimeout(r, 2500); });
          await drvS.ensureChapterEditor(1);
          await new Promise(function (r) { setTimeout(r, 2500); });
          const para = '雨点砸在铁皮上，声音密得像有人在屋顶上撒豆子。';
          let body = ''; while (body.length < 1200) body += para;
          await drvS.fillChapterSerial(1);
          await drvS.fillChapterTitle('墨引自检待删');
          await drvS.fillBodyFast(body);
          await new Promise(function (r) { setTimeout(r, 3000); });
          // 点下一步
          await drvS.cdp.eval('(function(){var ns=document.querySelectorAll("button");for(var i=0;i<ns.length;i++){var e=ns[i];if((e.textContent||"").trim()==="下一步"){e.click();return true;}}return false;})()').catch(function () { return false; });
          await new Promise(function (r) { setTimeout(r, 6000); });
          // 若出现内容检测，选仅基础检测
          await drvS.cdp.eval('(function(){var ns=document.querySelectorAll("span,button,div");for(var i=0;i<ns.length;i++){var e=ns[i];if((e.textContent||"").trim()==="仅基础检测"&&e.children.length===0){e.click();return true;}}return false;})()').catch(function () { return false; });
          await new Promise(function (r) { setTimeout(r, 9000); });
          rep.settingText = String(await drvS.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(-700);
          rep.panel = await drvS.cdp.eval('(function(){' +
            'var o={radios:[],btns:[],labels:[]};' +
            'var all=document.querySelectorAll("input[type=radio],span,label,button");' +
            'for(var i=0;i<all.length;i++){var e=all[i];var r=e.getBoundingClientRect();' +
            'var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
            'if(e.tagName==="INPUT"&&e.type==="radio"){o.radios.push({checked:e.checked,val:e.value,x:Math.round(r.x),y:Math.round(r.y)});}' +
            'else if(e.tagName==="BUTTON"){o.btns.push({t:t.slice(0,12),dis:!!e.disabled,cls:String(e.className).slice(0,40),x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width)});}' +
            'else if(t.length<=4&&t.length>0&&r.width>4&&r.width<80&&r.height>6&&r.height<40){o.labels.push({t:t,tag:e.tagName,cls:String(e.className).slice(0,35),x:Math.round(r.x),y:Math.round(r.y)});}}' +
            'return o;})()').catch(function (e) { return {err:e.message}; });
          rep.shot = await drvS.takeScreenshot(probeDir0, 'setting-diag');
          // 记录「是」按钮候选与「确认提交」的真实坐标
          rep.cands = await drvS.cdp.eval('(function(){var o=[];' +
            'var ns=document.querySelectorAll("span,button,label,div");' +
            'for(var i=0;i<ns.length;i++){var e=ns[i];var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
            'if(t!=="是"&&t!=="否"&&t!=="确认提交"&&t!=="取消") continue;' +
            'var r=e.getBoundingClientRect(); o.push({t:t,tag:e.tagName,ch:e.children.length,cls:String(e.className).slice(0,30),x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)});}' +
            'return o;})()').catch(function () { return null; });
          // 真实鼠标点「是」，再截图看是否选中
          const yesPos = (rep.cands || []).filter(function (c) { return c.t === '是' && c.ch === 0 && c.w > 4 && c.x > 0; })[0];
          if (yesPos) { await drvS.cdp.click(yesPos.x, yesPos.y); await new Promise(function (r) { setTimeout(r, 1200); }); }
          rep.radioState = await drvS.cdp.eval('(function(){' +
            'var out={checked:[], html:""};' +
            'var rs=document.querySelectorAll(".arco-radio-checked");' +
            'for(var i=0;i<rs.length;i++){out.checked.push((rs[i].textContent||"").trim());}' +
            'var box=null,ns=document.querySelectorAll("div,span,label");' +
            'for(var j=0;j<ns.length;j++){if((ns[j].textContent||"").trim()==="是否使用AI"){box=ns[j].parentElement;break;}}' +
            'if(box) out.html=box.innerHTML.slice(0,600);' +
            'return out;})()').catch(function () { return null; });
          rep.afterYesShot = await drvS.takeScreenshot(probeDir0, 'setting-after-yes');
          rep.afterYesText = String(await drvS.cdp.eval('(function(){' +
            'var t=document.body?document.body.innerText:""; var i=t.indexOf("是否使用AI");' +
            'return i>=0? t.slice(i, i+80) : "noai";})()').catch(function () { return ''; }));
          // 检查「确认提交」坐标上真正命中的元素（看是否被遮罩盖住）
          const subPos = (rep.cands || []).filter(function (c) { return c.t === '确认提交' && c.w > 4; })[0];
          rep.hitTest = await drvS.cdp.eval('(function(x,y){' +
            'var el=document.elementFromPoint(x,y); if(!el) return null;' +
            'var chain=[]; var p=el; for(var i=0;i<6&&p;i++){chain.push(p.tagName+"."+String(p.className).slice(0,40)); p=p.parentElement;}' +
            'return {tag:el.tagName, cls:String(el.className).slice(0,60), text:(el.textContent||"").trim().slice(0,20), chain:chain};})(' +
            (subPos ? subPos.x : 0) + ',' + (subPos ? subPos.y : 0) + ')').catch(function (e) { return { err: e.message }; });
          // 找出所有「确认提交」按钮的完整层级与可见性
          rep.submitBtns = await drvS.cdp.eval('(function(){var o=[];' +
            'var ns=document.querySelectorAll("button");' +
            'for(var i=0;i<ns.length;i++){var e=ns[i];' +
            'if((e.textContent||"").trim()!=="确认提交") continue;' +
            'var r=e.getBoundingClientRect(); var st=getComputedStyle(e);' +
            'var p=e.parentElement, pc=[]; for(var k=0;k<4&&p;k++){ pc.push(String(p.className).slice(0,30)); p=p.parentElement; }' +
            'o.push({x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),' +
            'dis:!!e.disabled, vis:st.visibility, disp:st.display, op:st.opacity, pe:st.pointerEvents, parents:pc});}' +
            'return o;})()').catch(function () { return null; });
          if (subPos) { await drvS.cdp.click(subPos.x, subPos.y); await new Promise(function (r) { setTimeout(r, 4000); }); }
          rep.afterSubmit = String(await drvS.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 500);
          rep.afterSubmitShot = await drvS.takeScreenshot(probeDir0, 'setting-after-submit');
        } catch (e) { rep.error = e.message; }
        try { fs.writeFileSync(path.join(probeDir0, 'setting-diag.json'), JSON.stringify(rep, null, 2)); } catch (e) {}
        probeDone = true;
        console.log('SETTING_DIAG');
        setTimeout(function () { app.exit(0); }, 400);
        return;
      }

      // === 独立清理模式：只清测试草稿，绝不碰正式章节 ===
      if (process.env.NS_CLEAN_ONLY === '1') {
        const rep = { at: Date.now(), steps: [] };
        const dirC = probeDir0;
        try { fs.mkdirSync(dirC, { recursive: true }); } catch (e) {}
        try {
          const listC = ctx.projects.list() || [];
          const pidC = process.env.NS_PROBE_PROJECT || (listC[0] && listC[0].id);
          const projC = pidC ? ctx.projects.get(pidC) : null;
          const titleC = (projC && projC.meta && projC.meta.title) || '';
          rep.project = pidC; rep.title = titleC;
          const drvC = await getDriver(pidC, 'fanqie', function (e) { if (rep.steps.length < 200) rep.steps.push({ e: e.text, ms: Date.now() - rep.at }); });
          rep.steps.push({ step: 'workbench', url: drvC.cdp.wc.getURL() });
          await drvC.openBook({ title: titleC }, {});
          rep.steps.push({ step: 'openBook', url: drvC.cdp.wc.getURL() });
          rep.clean = await drvC.cleanDrafts(['墨引自检','未命名草稿']).catch(function (e) { return { ok: false, why: e.message }; });
          rep.finalText = String(await drvC.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 900);
          rep.shot = await drvC.takeScreenshot(dirC, 'clean-final');
        } catch (e) { rep.error = e.message; }
        try { fs.writeFileSync(path.join(probeDir0, 'clean-report.json'), JSON.stringify(rep, null, 2)); } catch (e) {}
        probeDone = true;
        console.log('CLEAN_REPORT ' + path.join(probeDir0, 'clean-report.json'));
        setTimeout(function () { app.exit(0); }, 400);
        return;
      }

      const t0 = Date.now();
      const flush = function () {
        try { fs.writeFileSync(path.join(probeDir0, 'real-probe.json'), JSON.stringify(out, null, 2)); } catch (e) {}
      };
      const mark = function (name, extra) {
        out.steps.push(Object.assign({ step: name, ms: Date.now() - t0 }, extra || {}));
        console.log('PROBE_STEP ' + name + ' @' + (Date.now() - t0) + 'ms');
        flush();
      };
      try {
        const list = ctx.projects.list() || [];
        const pid = process.env.NS_PROBE_PROJECT || (list[0] && list[0].id);
        const proj = pid ? ctx.projects.get(pid) : null;
        const title = process.env.NS_PROBE_TITLE || (proj && proj.meta && proj.meta.title) || '';
        out.project = pid; out.title = title;
        const events = [];
        const drv = await getDriver(pid, 'fanqie', function (e) {
          try { events.push(Object.assign({ ms: Date.now() - t0 }, e)); } catch (err) {}
          out.events = events.slice(-80);
        });
        mark('openWorkbench', { url: drv.cdp.wc.getURL() });
        const entered = await drv.openBook({ title: title }, {}).catch(function (e) { out.openBookError = e.message; return false; });
        mark('openBook', { ok: !!entered, url: drv.cdp.wc.getURL() });
        await new Promise(function (r) { setTimeout(r, 3000); });
        out.hasEditor = await drv.hasEditor().catch(function () { return false; });
        const { DUMP_SCRIPT } = require('../debug/dump.js');
        out.dump = await drv.cdp.eval(DUMP_SCRIPT).catch(function () { return null; });
        out.shot = await drv.takeScreenshot(dir, 'real-probe');
        out.pageText = String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 1200);

        // 清理：列出草稿箱里的章节，便于删除自检产生的草稿
        if (process.env.NS_PROBE_DRAFTS === '1' && process.env.NS_PROBE_CLEAN !== '1') {
          out.drafts = await drv.cdp.eval('(function(){' +
            'var btn=null,ns=document.querySelectorAll("div,span,a,button");' +
            'for(var i=0;i<ns.length;i++){var t=(ns[i].textContent||"").replace(/\\s+/g," ").trim();' +
            'if(t==="草稿箱"&&ns[i].children.length<=1){btn=ns[i];break;}}' +
            'if(btn){btn.click();}' +
            'return true;})()').catch(function () { return false; });
          await new Promise(function (r) { setTimeout(r, 2500); });
          out.draftText = String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 1500);
          out.draftHtml = await drv.cdp.eval('(function(){' +
            'var KEY="墨引自检"; var all=document.querySelectorAll("*"); var leaf=null;' +
            'for(var i=0;i<all.length;i++){var e=all[i];' +
            'if(e.children.length===0 && (e.textContent||"").indexOf(KEY)>=0){ leaf=e; break; }}' +
            'if(!leaf) return {err:"leaf not found"};' +
            'var row=leaf; for(var k=0;k<8;k++){ if(!row.parentElement) break;' +
            'row=row.parentElement; if((row.textContent||"").indexOf("168")>=0) break; }' +
            'var els=row.querySelectorAll("*"); var btns=[];' +
            'for(var j=0;j<els.length;j++){var e2=els[j];var r=e2.getBoundingClientRect();' +
            'var tx=(e2.textContent||"").replace(/\\s+/g," ").trim();' +
            'if(e2.children.length>0 && tx.length>18) continue;' +
            'btns.push({tag:e2.tagName,cls:String(e2.className).slice(0,60),txt:tx.slice(0,20),' +
            'title:e2.getAttribute("title")||"",w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.x),y:Math.round(r.y)});}' +
            'return {rowText:(row.textContent||"").replace(/\\s+/g," ").trim().slice(0,120), html:row.innerHTML.slice(0,3000), btns:btns.slice(0,50),' +
              'row_x: Math.round(row.getBoundingClientRect().x + row.getBoundingClientRect().width/2),' +
              'row_y: Math.round(row.getBoundingClientRect().y + row.getBoundingClientRect().height/2)};})()').catch(function () { return null; });
          // 清理自检产生的草稿（含章节草稿「墨引自检待删」）
          if (process.env.NS_PROBE_CLEAN === '1') {
            out.cleanRes = await drv.cleanDrafts(['墨引自检', '未命名草稿']).catch(function (e) { return { ok: false, why: e.message }; });
            out.draftTextAfter = String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 700);
            out.shotClean = await drv.takeScreenshot(dir, 'real-cleaned');
          }
          if (false) {
            out.cleaned = [];
            await drv.cdp.eval('(function(){var ns=document.querySelectorAll("div,span,a,button");' +
              'for(var i=0;i<ns.length;i++){var t=(ns[i].textContent||"").replace(/\\s+/g," ").trim();' +
              'if(t==="草稿箱"&&ns[i].children.length<=1){ns[i].click();return true;}}return false;})()').catch(function () { return false; });
            await new Promise(function (r) { setTimeout(r, 2500); });
            for (let round = 0; round < 6; round++) {
              const rowTxt = await drv.cdp.eval('(function(){' +
                'var trs=document.querySelectorAll("tr");' +
                'for(var i=0;i<trs.length;i++){var t=(trs[i].textContent||"").replace(/\\s+/g," ").trim();' +
                'if(t.indexOf("墨引自检")<0 && t.indexOf("未命名草稿")<0) continue;' +
                'var del=trs[i].querySelector(".tomato-delete,.icon-delete,[class*=delete]");' +
                'if(!del) continue; del.click(); return t.slice(0,40);} return "";})()').catch(function () { return ''; });
              if (!rowTxt) break;
              await new Promise(function (r) { setTimeout(r, 1200); });
              const conf = await drv.cdp.eval('(function(){' +
                'var ns=document.querySelectorAll("button,span,div[role=button],a");' +
                'for(var i=0;i<ns.length;i++){var e=ns[i];var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
                'if(t!=="确定"&&t!=="删除"&&t!=="确认"&&t!=="确定删除"&&t!=="我知道了") continue;' +
                'var r=e.getBoundingClientRect(); if(r.width<20) continue;' +
                'if(e.closest("tr")&&t!=="删除") continue;' +
                'e.click(); return t;} return "";})()').catch(function () { return ''; });
              out.cleaned.push({ row: rowTxt, confirm: conf });
              await new Promise(function (r) { setTimeout(r, 1800); });
            }
            out.draftTextAfter = String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 800);
            out.shotClean = await drv.takeScreenshot(dir, 'real-probe-cleaned');
          }

          out.trs = await drv.cdp.eval('(function(){var o=[];var trs=document.querySelectorAll("tr");' +
            'for(var i=0;i<trs.length;i++){var t=(trs[i].textContent||"").replace(/\\s+/g," ").trim();' +
            'if(t.indexOf("墨引自检")>=0||t.indexOf("未命名草稿")>=0){o.push({txt:t.slice(0,60), html:trs[i].innerHTML.slice(0,1200)});}}' +
            'return o;})()').catch(function () { return null; });

          // 打开草稿箱里的草稿，看看编辑器里有没有「删除」
          // 诊断删除确认弹层（简化版，直接抓弹层 HTML）
          if (process.env.NS_PROBE_DELDIAG === '1') {
            out.dd1 = await drv.cdp.eval('(function(){' +
              'var ns=document.querySelectorAll("div,span,a,button");' +
              'for(var i=0;i<ns.length;i++){var t=(ns[i].textContent||"").replace(/\\s+/g," ").trim();' +
              'if(t==="草稿箱"&&ns[i].children.length<=1){ns[i].click();return "ok";}}return "no-tab";})()')
              .catch(function (e) { return 'ERR1:' + e.message; });
            await new Promise(function (r) { setTimeout(r, 4000); });
            out.dd2 = await drv.cdp.eval('(function(){return document.querySelectorAll("tr").length + "|" + (document.body.innerText.indexOf("墨引自检")>=0);})()')
              .catch(function (e) { return 'ERR2:' + e.message; });
            out.dd3 = await drv.cdp.eval('(function(){var trs=document.querySelectorAll("tr");' +
              'for(var i=0;i<trs.length;i++){if((trs[i].textContent||"").indexOf("墨引自检")<0) continue;' +
              'var d=trs[i].querySelector(".tomato-delete,.icon-delete,[class*=delete]");' +
              'if(!d) return "no-icon|" + trs[i].innerHTML.slice(-300);' +
              'd.click(); return "clicked";} return "no-row";})()')
              .catch(function (e) { return 'ERR3:' + e.message; });
            await new Promise(function (r) { setTimeout(r, 2500); });
            out.dd4 = await drv.cdp.eval('(function(){var ms=document.querySelectorAll("[class*=modal],[class*=dialog],[class*=confirm],[class*=popconfirm],[class*=popover]");' +
              'var o=[];for(var i=0;i<ms.length;i++){var m=ms[i];var r=m.getBoundingClientRect();' +
              'if(r.width<50) continue; o.push({cls:String(m.className).slice(0,50), html:m.innerHTML.slice(0,500)});} return o;})()')
              .catch(function (e) { return 'ERR4:' + e.message; });
            out.ddShot = await drv.takeScreenshot(dir, 'dd');
          }
          if (false) {
            await drv.cdp.eval('(function(){var ns=document.querySelectorAll("div,span,a,button");' +
              'for(var i=0;i<ns.length;i++){var t=(ns[i].textContent||"").replace(/\\s+/g," ").trim();' +
              'if(t==="草稿箱"&&ns[i].children.length<=1){ns[i].click();return true;}}return false;})()').catch(function () { return false; });
            await new Promise(function (r) { setTimeout(r, 2500); });
            out.delClick = await drv.cdp.eval('(function(){var trs=document.querySelectorAll("tr");' +
              'for(var i=0;i<trs.length;i++){var t=(trs[i].textContent||"").replace(/\\s+/g," ").trim();' +
              'if(t.indexOf("墨引自检")<0) continue;' +
              'var d=trs[i].querySelector(".tomato-delete,.icon-delete,[class*=delete]");' +
              'if(!d) return "no-icon"; d.click(); return "clicked";} return "no-row";})()').catch(function () { return ''; });
            await new Promise(function (r) { setTimeout(r, 2000); });
            out.delModal = await drv.cdp.eval('(function(){' +
              'var o={bodyText:(document.body?document.body.innerText:"").replace(/\\s+/g," ").slice(-400), btns:[], modals:[]};' +
              'var ns=document.querySelectorAll("button,span,div[role=button],a");' +
              'for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();' +
              'var t=(e.textContent||"").replace(/\\s+/g," ").trim(); if(!t||t.length>12) continue;' +
              'if(r.width<10||r.height<8) continue;' +
              'o.btns.push(t+"|"+e.tagName+"|"+String(e.className).slice(0,30)+"|"+Math.round(r.x)+","+Math.round(r.y));}' +
              'var ms=document.querySelectorAll("[class*=modal],[class*=dialog],[class*=confirm],[role=dialog]");' +
              'for(var j=0;j<ms.length;j++){var m=ms[j];var r2=m.getBoundingClientRect();' +
              'if(r2.width<100) continue; o.modals.push(String(m.className).slice(0,60)+" :: "+(m.textContent||"").replace(/\\s+/g," ").slice(0,160));}' +
              'return o;})()').catch(function () { return null; });
            out.delShot = await drv.takeScreenshot(dir, 'real-del-diag');
          }

          if (process.env.NS_PROBE_DRAFT_OPEN === '1') {
            await drv.cdp.eval('(function(){var ns=document.querySelectorAll("div,span,a,button");' +
              'for(var i=0;i<ns.length;i++){var t=(ns[i].textContent||"").replace(/\\s+/g," ").trim();' +
              'if(t==="草稿箱"&&ns[i].children.length<=1){ns[i].click();return true;}}return false;})()').catch(function () { return false; });
            await new Promise(function (r) { setTimeout(r, 2500); });
            const clicked = await drv.cdp.eval('(function(){' +
              'var ns=document.querySelectorAll("a,span,div");' +
              'for(var i=0;i<ns.length;i++){var el=ns[i];' +
              'if((el.textContent||"").indexOf("墨引自检")<0) continue;' +
              'if(el.tagName!=="A") continue; var r=el.getBoundingClientRect(); if(r.width<20) continue;' +
              'el.click(); return el.getAttribute("href")||"clicked";} return "";})()').catch(function () { return ''; });
            out.draftOpen = clicked;
            await new Promise(function (r) { setTimeout(r, 4000); });
            out.draftUrl = drv.cdp.wc.getURL();
            out.draftButtons = await drv.cdp.eval('(function(){var o=[];var ns=document.querySelectorAll("button,a,span,div[role=button]");' +
              'for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
              'if(!t||t.length>12)continue; if(r.width<20||r.height<12)continue;' +
              'o.push({t:t,x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)});}return o.slice(0,40);})()').catch(function () { return null; });
            out.shotDraft = await drv.takeScreenshot(dir, 'real-probe-draft-open');
          }

          // 悬停行，很多「删除」按钮要 hover 才出现
          if (out.draftHtml && out.draftHtml.row_y > 0) {
            try {
              const wc4 = drv.cdp.wc;
              wc4.sendInputEvent({ type: 'mouseMove', x: out.draftHtml.row_x, y: out.draftHtml.row_y });
              await new Promise(function (r) { setTimeout(r, 1200); });
              out.hoverBtns = await drv.cdp.eval('(function(){var out=[];' +
                'var ns=document.querySelectorAll("button,a,span,i,img,svg");' +
                'for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();' +
                'var tx=(e.textContent||"").replace(/\\s+/g," ").trim();var ti=e.getAttribute("title")||"";' +
                'var cl=String(e.className||"");' +
                'if(tx&&tx.length>10)continue;' +
                'if(!ti&&!tx&&!/delete|trash|del|remove/i.test(cl))continue;' +
                'if(r.width<8||r.height<8)continue;' +
                'out.push({tag:e.tagName,txt:tx,title:ti,cls:cl.slice(0,50),x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)});}' +
                'return out.slice(0,30);})()').catch(function () { return null; });
              out.shot5 = await drv.takeScreenshot(dir, 'real-probe-drafts-hover');
            } catch (e) { out.hoverErr = e.message; }
          }
          out.shot4 = await drv.takeScreenshot(dir, 'real-probe-drafts');
        }

        // 诊断：把「新建章节」这一块的真实 DOM 打出来（判断它到底是 a / button / div）
        out.newChapterCandidates = await drv.cdp.eval('(function(){' +
          'var out=[]; var ns=document.querySelectorAll("*");' +
          'for(var i=0;i<ns.length;i++){ var el=ns[i];' +
          'var t=(el.textContent||"").replace(/\\s+/g," ").trim();' +
          'if(t!=="新建章节" && t!=="新建分卷" && t!=="写新章节") continue;' +
          'var r=el.getBoundingClientRect(); if(r.width<8) continue;' +
          'out.push({tag:el.tagName, cls:String(el.className).slice(0,60), id:el.id, href:el.getAttribute("href")||"",' +
          ' x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2), w:Math.round(r.width), h:Math.round(r.height),' +
          ' parentTag:el.parentElement?el.parentElement.tagName:"", parentCls:el.parentElement?String(el.parentElement.className).slice(0,50):""});' +
          'if(out.length>8) break; } return out; })()').catch(function () { return null; });

        // 第二阶段（可选）：点「新建章节」并识别编辑器里的标题/正文（不写任何内容）
        if (process.env.NS_PROBE_EDITOR === '1') {
          const ok = await drv.ensureChapterEditor(1).catch(function (e) { out.editorError = e.message; return false; });
          mark('ensureChapterEditor', { ok: !!ok, url: drv.cdp.wc.getURL() });
          await new Promise(function (r) { setTimeout(r, 3000); });
          out.hasEditor2 = await drv.hasEditor().catch(function () { return false; });
          out.els = await drv.pickChapterEls().catch(function (e) { return { error: e.message }; });
          out.dump2 = await drv.cdp.eval(DUMP_SCRIPT).catch(function () { return null; });
          out.shot2 = await drv.takeScreenshot(dir, 'real-probe-editor');
          if (process.env.NS_PROBE_PUBLISH === '1') {
            const putTitle = process.env.NS_PROBE_CHAP_TITLE || '墨引自检待删';
            // 生成「不重复」的正文（番茄有「大段落重复」校验，循环段落会被拒）
            const seeds = ['雨点砸在铁皮上','风从巷口灌进来','楼道里的灯忽明忽暗','他把外套挂在门后','桌上的茶水已经凉透',
              '远处传来汽笛声','墙上的钟走得很慢','她低头看了看掌心','窗外梧桐叶落了一地','厨房里水龙头没关紧'];
            const tails = ['，声音密得像有人在屋顶上撒豆子','，带着潮湿的土腥味','，照着斑驳的石灰墙面','，袖口还沾着昨夜的雨',
              '，杯底沉着几片茶叶','，惊起电线上的几只麻雀','，秒针一下一下敲在心上','，掌纹里全是细小的伤痕',
              '，风一吹就打着旋儿','，滴答声越来越清晰'];
            const mids = ['陆昭把手里的票根又看了一遍','沈砚没有立刻回答','他忽然停住脚步','她把信纸折了两折',
              '门外有人轻轻叩了三下','桌上的手机震了一下','楼梯拐角传来脚步声','窗玻璃上凝起一层雾',
              '他点燃一根烟又掐灭','她抬眼看了一下门口'];
            const ends = ['这一次他没有再犹豫','这一次她终于开了口','屋里的空气像是凝住了','答案其实早就写在纸上'];
            const times = ['天亮还早','雨还没停','钟声刚过十二点','街上已经没人了'];
            let body = '';
            for (let si = 0; si < 60 && body.replace(/\\s/g, '').length < 1300; si++) {
              body += seeds[si % seeds.length] + tails[(si * 3) % tails.length] + '，' + mids[(si * 7) % mids.length] +
                '，' + ends[si % ends.length] + '。第' + ['一','二','三','四','五','六','七','八','九','十'][si % 10] + '个念头闪过的时候，' +
                times[(si * 2) % times.length] + '。';
            }
            out.pubTitle = putTitle;
            out.pubBodyLen = body.replace(/\s/g, '').length;
            const tA = Date.now();
            out.serialProbe = await drv.cdp.eval('(function(){var o=[];' +
              'var ns=document.querySelectorAll("input,textarea");' +
              'for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();' +
              'o.push({cls:String(e.className).slice(0,60),ph:e.placeholder||"",val:e.value||"",' +
              'w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.x),y:Math.round(r.y),' +
              'sib:(e.parentElement?String(e.parentElement.textContent||"").replace(/\\s+/g," ").trim().slice(0,20):"")});}' +
              'return o.slice(0,20);})()').catch(function () { return null; });
            out.pubSerial = await drv.fillChapterSerial(1).catch(function (e) { return 'ERR:' + e.message; });
            out.pubFillTitle = await drv.fillChapterTitle(putTitle).catch(function (e) { return 'ERR:' + e.message; });
            out.pubFillBody = await drv.fillBodyFast(body).catch(function (e) { return 'ERR:' + e.message; });
            out.pubFillMs = Date.now() - tA;
            await new Promise(function (r) { setTimeout(r, 2500); });
            out.pubEls = await drv.pickChapterEls().catch(function () { return null; });
            out.pubShotBefore = await drv.takeScreenshot(dir, 'real-pub-before');
            // 先点击「下一步」，逐步看清番茄的反应
            out.btnProbe = await drv.cdp.eval('(function(){var o=[];' +
              'var ns=document.querySelectorAll("button,a,span,div[role=button]");' +
              'for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();' +
              'var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
              'if(!/^(下一步|存草稿|发布|保存)$/.test(t)) continue;' +
              'o.push({t:t,tag:e.tagName,cls:String(e.className).slice(0,40),x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:Math.round(r.width)});}' +
              'return o;})()').catch(function () { return null; });
            const nx = (out.btnProbe || []).filter(function (b) { return b.t === '下一步'; })[0];
            if (nx) {
              const wc2 = drv.cdp.wc;
              wc2.sendInputEvent({ type: 'mouseMove', x: nx.x, y: nx.y });
              await new Promise(function (r) { setTimeout(r, 120); });
              wc2.sendInputEvent({ type: 'mouseDown', x: nx.x, y: nx.y, button: 'left', clickCount: 1 });
              await new Promise(function (r) { setTimeout(r, 90); });
              wc2.sendInputEvent({ type: 'mouseUp', x: nx.x, y: nx.y, button: 'left', clickCount: 1 });
              out.nextClicked = true;
            }
            await new Promise(function (r) { setTimeout(r, 4500); });
            out.editorState = await drv.cdp.eval('(function(){' +
              'var o={inputs:[],btns:[],errs:[]};' +
              'var ins=document.querySelectorAll("input");' +
              'for(var i=0;i<ins.length;i++){var e=ins[i];var r=e.getBoundingClientRect();' +
              'if(r.width<10) continue; o.inputs.push({cls:String(e.className).slice(0,40),val:String(e.value||""),ph:String(e.placeholder||""),w:Math.round(r.width)});}' +
              'var bs=document.querySelectorAll("button");' +
              'for(var j=0;j<bs.length;j++){var b=bs[j];var r2=b.getBoundingClientRect();' +
              'var t=(b.textContent||"").replace(/\\s+/g," ").trim(); if(t.length>8) continue;' +
              'o.btns.push({t:t,dis:!!b.disabled,cls:String(b.className).slice(0,45),w:Math.round(r2.width),x:Math.round(r2.x),y:Math.round(r2.y)});}' +
              'var es=document.querySelectorAll("[class*=error],[class*=warning],[class*=invalid],[class*=tip]");' +
              'for(var k=0;k<es.length;k++){var t2=(es[k].textContent||"").replace(/\\s+/g," ").trim();' +
              'if(t2&&t2.length<60) o.errs.push(t2);}' +
              'return o;})()').catch(function () { return null; });
            // === 逐步骤真机流程诊断（记录每步页面状态）===
            out.flow = [];
            const snap = async function (tag) {
              const st = {
                tag: tag,
                url: drv.cdp.wc.getURL(),
                text: String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })),
              };
              st.head = st.text.replace(/\s+/g, ' ').slice(0, 160);
              st.tail = st.text.replace(/\s+/g, ' ').slice(-260);
              st.btns = await drv.cdp.eval('(function(){var o=[];var ns=document.querySelectorAll("button");' +
                'for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();' +
                'var t=(e.textContent||"").replace(/\\s+/g," ").trim(); if(!t||t.length>10||r.width<10) continue;' +
                'o.push(t+(e.disabled?"(灰)":"")+"@"+Math.round(r.x)+","+Math.round(r.y));}return o.slice(0,14);})()').catch(function () { return null; });
              out.flow.push(st);
            };
            const clickByTextFlow = async function (label) {
              const r2 = await drv.cdp.eval('(function(lbl){' +
                'var ns=document.querySelectorAll("button,a,span,div[role=button],div");' +
                'for(var i=0;i<ns.length;i++){var e=ns[i];' +
                'var t=(e.textContent||"").replace(/\\s+/g," ").trim(); if(t!==lbl) continue;' +
                'var r=e.getBoundingClientRect(); if(r.width<8) continue;' +
                'try{e.scrollIntoView({block:"center",behavior:"instant"});}catch(err){}' +
                'e.click(); return t;} return "";})(' + JSON.stringify(label) + ')').catch(function () { return ''; });
              await new Promise(function (r3) { setTimeout(r3, 2600); });
              return r2;
            };
            await snap('initial');
            out.flowStep1 = await clickByTextFlow('下一步');
            await snap('after-下一步');
            out.flowStep2 = await clickByTextFlow('仅基础检测');
            await snap('after-仅基础检测');
            out.flowStep3 = await clickByTextFlow('全面检测');
            await snap('after-全面检测');
            out.flowStep4 = await clickByTextFlow('下一步');
            await snap('after-下一步2');
            out.pubShotFlow = await drv.takeScreenshot(dir, 'real-pub-flow');

            // 捕获页面 console 与异常，看点击后到底报了什么
            out.consoleLog = [];
            try {
              const wc0 = drv.cdp.wc;
              wc0.on('console-message', function (ev, level, message) {
                if (out.consoleLog.length < 40) out.consoleLog.push(String(message).slice(0, 200));
              });
            } catch (e) {}
            // 逐步诊断：先元素 click，看页面有没有变化
            const step1 = await drv.cdp.eval('(function(){' +
              'var ns=document.querySelectorAll("button");' +
              'for(var i=0;i<ns.length;i++){var e=ns[i];var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
              'if(t!=="下一步") continue; e.click(); return "clicked";} return "notfound";})()').catch(function (e) { return 'ERR:' + e.message; });
            out.step1 = step1;
            await new Promise(function (r) { setTimeout(r, 4000); });
            out.tailText = String(await drv.cdp.eval('(function(){var t=document.body?document.body.innerText:"";return t.slice(-400)})()').catch(function () { return ''; }));
            out.tips = await drv.cdp.eval('(function(){var o=[];' +
              'var ns=document.querySelectorAll("[class*=tip],[class*=error],[class*=message],[class*=notice],[class*=toast],[class*=required]");' +
              'for(var i=0;i<ns.length;i++){var e=ns[i];var t=(e.textContent||"").replace(/\\s+/g," ").trim();' +
              'var r=e.getBoundingClientRect(); if(!t||t.length>60||r.width<5) continue; o.push(t);} return o.slice(0,15);})()').catch(function () { return null; });
            out.step1State = {
              url: drv.cdp.wc.getURL(),
              hasPublishSetting: await drv.cdp.eval('(function(){return /立即发布|发布设置|定时发布|章节发布/.test(document.body?document.body.innerText:"")})()').catch(function () { return null; }),
              text: String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).replace(/\s+/g, ' ').slice(0, 200)
            };
            out.afterNext = {
              url: drv.cdp.wc.getURL(),
              text: String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 700),
              toasts: await drv.cdp.eval('(function(){var o=[];var ns=document.querySelectorAll("[class*=message],[class*=toast],[class*=notification],[class*=notice]");' +
                'for(var i=0;i<ns.length;i++){var t=(ns[i].textContent||"").replace(/\\s+/g," ").trim();if(t&&t.length<80)o.push(t);}return o.slice(0,8);})()').catch(function () { return null; })
            };
            out.pubShotAfterNext = await drv.takeScreenshot(dir, 'real-pub-next');

            const tB = Date.now();
            out.pub = await drv.publish({ title: putTitle, saveTimeoutMs: 25000, timeout: 45000 }).catch(function (e) { return { ok: false, err: e.message }; });
            out.pubMs = Date.now() - tB;
            out.pubUrl = drv.cdp.wc.getURL();
            out.pubText = String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 1200);
            out.pubShotAfter = await drv.takeScreenshot(dir, 'real-pub-after');
            // 核实：回到章节管理页，看这一章到底进没进「章节列表」
            try {
              const encTitle = encodeURIComponent(String(out.title || ''));
              await drv.go('https://fanqienovel.com/main/writer/chapter-manage/7714341335389457470&' + encTitle + '?type=1');
              await new Promise(function (r) { setTimeout(r, 4000); });
              out.verifyText = String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 1500);
              out.verifyHasChapter = /墨引自检待删/.test(out.verifyText);
              out.verifyDraftCount = (out.verifyText.match(/共(\d+)篇草稿/) || [])[1] || '';
              out.pubShotVerify = await drv.takeScreenshot(dir, 'real-pub-verify');
            } catch (e) { out.verifyErr = e.message; }
          }

          if (process.env.NS_PROBE_FILL === '1') {
            const t2 = Date.now();
            out.fillTitle = await drv.fillChapterTitle('墨引自检不要发布').catch(function (e) { return 'ERR:' + e.message; });
            out.fillMs1 = Date.now() - t2;
            const demo = '这是一段用于自检的占位正文。'.repeat(12);
            const t3 = Date.now();
            out.fillBody = await drv.fillBodyFast(demo).catch(function (e) { return 'ERR:' + e.message; });
            out.fillMs2 = Date.now() - t3;
            await new Promise(function (r) { setTimeout(r, 1500); });
            out.elsAfter = await drv.pickChapterEls().catch(function () { return null; });
            out.expectBody = demo.replace(/\s/g, '').length;
            out.shot3 = await drv.takeScreenshot(dir, 'real-probe-filled');
          }
          out.afterEditor = {
            url: drv.cdp.wc.getURL(),
            text: String(await drv.cdp.eval('(function(){return document.body?document.body.innerText:""})()').catch(function () { return ''; })).slice(0, 900),
            editables: await drv.cdp.eval('(function(){var ns=document.querySelectorAll("[contenteditable=true],textarea,input");' +
              'var o=[];for(var i=0;i<ns.length;i++){var e=ns[i];var r=e.getBoundingClientRect();' +
              'o.push({tag:e.tagName,cls:String(e.className).slice(0,50),ph:e.getAttribute("data-placeholder")||e.placeholder||"",' +
              'w:Math.round(r.width),h:Math.round(r.height),len:(e.innerText||e.value||"").length});}return o.slice(0,12);})()').catch(function () { return null; }),
          };
        }
      } catch (e) {
        out.error = e.message;
      }
      try { fs.writeFileSync(path.join(dir, 'real-probe.json'), JSON.stringify(out, null, 2)); } catch (e) {}
      probeDone = true;
      console.log('REAL_PROBE ' + path.join(dir, 'real-probe.json'));
      setTimeout(function () { app.exit(0); }, 400);
    })();
    return;
  }

  // 中文应用菜单（Electron 默认是 File/Edit/View/Window/Help）
  try {
    require('./menu.js').installChineseMenu({
      openStudio: () => { try { mainWindow.webContents.send('menu:command', 'new-project'); mainWindow.focus(); } catch (e) {} },
      openDataDir: () => { try { shell.openPath(ctx.dir); } catch (e) {} },
      backup: () => { try { mainWindow.webContents.send('menu:command', 'backup'); } catch (e) {} },
      checkUpdate: () => { try { mainWindow.webContents.send('menu:command', 'check-update'); } catch (e) {} },
      openManual: () => { try { shell.openExternal('https://github.com/jianbaobao/NovelStudio#readme'); } catch (e) {} },
    });
  } catch (e) { /* 菜单失败不影响主流程 */ }
  if (process.argv.some((a) => a === '--e2e' || a === '--e2e-picker')) {
    const os = require('os');
    const outFile = path.join(os.tmpdir(), 'ns-e2e-result.json');
    const crashLog = path.join(os.tmpdir(), 'ns-e2e-crash.log');
    try { fs.writeFileSync(crashLog, ''); } catch (e) {}
    const dump = (obj) => { try { fs.writeFileSync(outFile, JSON.stringify(obj, null, 2)); } catch (e) {} };
    process.on('uncaughtException', (err) => {
      try { fs.appendFileSync(crashLog, 'UNCAUGHT ' + ((err && err.stack) || err) + '\n'); } catch (e) {}
      console.log('E2E_UNCAUGHT ' + ((err && err.stack) || err));
      dump({ ok: false, fatal: String((err && err.stack) || err) });
      setTimeout(() => app.exit(3), 200);
    });
    process.on('unhandledRejection', (err) => {
      try { fs.appendFileSync(crashLog, 'REJECT ' + ((err && err.stack) || err) + '\n'); } catch (e) {}
      console.log('E2E_REJECT ' + ((err && err.stack) || err));
    });
    const pickerMode = process.argv.includes('--e2e-picker');
    try {
      const mod = require(pickerMode ? '../../tests/picker.cjs' : '../../tests/harness.cjs');
      const runE2E = pickerMode ? mod.runPicker : mod.runE2E;
      // 看门狗：任何一步卡死都不会让 CI / 自动化无限挂起
      const budgetMs = Number(process.env.NS_E2E_TIMEOUT_MS || 0) || (pickerMode ? 300000 : 600000);
      const watchdog = setTimeout(() => {
        try { fs.appendFileSync(crashLog, 'TIMEOUT after ' + budgetMs + 'ms' + String.fromCharCode(10)); } catch (e) {}
        console.log('E2E_TIMEOUT after ' + budgetMs + 'ms');
        let partial = null;
        try { partial = global.__nsE2EState ? global.__nsE2EState() : null; } catch (e) {}
        dump({ ok: false, fatal: 'e2e 超时（' + budgetMs + 'ms）', partial: partial });
        app.exit(4);
      }, budgetMs);
      if (watchdog.unref) watchdog.unref();
      // 收集渲染进程的 JS 报错：界面里出现未捕获异常也算失败
      const consoleErrors = [];
      mainWindow.webContents.on('console-message', function (e, level, message) {
        if (level >= 3 && message) consoleErrors.push(String(message).slice(0, 200));
      });
      mainWindow.webContents.once('did-finish-load', () => {
        runE2E({ app: app, mainWindow: mainWindow, ctx: ctx, browser: browser })
          .then((r) => {
            clearTimeout(watchdog);
            // 渲染进程报错 → 判定不通过（便于尽早发现界面回归）
            r = r || {};
            const real = consoleErrors.filter(function (m) { return !/net::ERR|Failed to load resource|favicon|Autofill|DevTools/i.test(m); });
            if (real.length) {
              r.ok = false;
              r.consoleErrors = real.slice(0, 5);
              r.failures = (r.failures || []).concat([{ name: 'renderer:console', detail: real.slice(0, 3) }]);
            }
            dump(r);
            console.log('E2E_RESULT ' + JSON.stringify(r));
            setTimeout(() => app.exit(r.ok ? 0 : 1), 400);
          })
          .catch((e) => {
            clearTimeout(watchdog);
            dump({ ok: false, fatal: String((e && e.stack) || e) });
            console.log('E2E_FATAL ' + ((e && e.stack) || e));
            setTimeout(() => app.exit(2), 400);
          });
      });
    } catch (e) {
      console.log('E2E_LOAD_FAIL ' + e.message);
    }
  }
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createMainWindow(); });
});

app.on('window-all-closed', () => {
  // 后台运行时不要退出（托盘还在）；E2E 与显式退出时正常结束
  const noTray = isE2EArg || !!process.env.NS_E2E || !!process.env.NS_E2E_PICKER || process.env.NS_NO_TRAY === '1';
  if (noTray || !backgroundEnabled()) { if (!isMac) app.quit(); }
});
app.on('before-quit', () => { isQuitting = true; });

// 未捕获异常不能只留在控制台：写进日志文件，用户导出日志时能看到根因
function logCrash(kind, err) {
  const msg = '[' + kind + '] ' + (err && err.stack ? err.stack : String(err));
  try { if (ctx && ctx.logger) ctx.logger.error('crash', msg.slice(0, 2000)); } catch (e) {}
  console.error('NS_CRASH ' + msg);
  reportCrash(kind, err);
}

/** 崩溃远程上报（opt-in）：settings.crash.reportUrl 非空才上报，匿名/脱敏，fire-and-forget。 */
function reportCrash(kind, err) {
  try {
    if (!ctx || !ctx.settings) return;
    const url = ctx.settings.get('crash.reportUrl', '');
    if (!url || !/^https?:\/\//i.test(url)) return;
    const payload = {
      app: 'novelstudio',
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      kind: String(kind || 'unknown'),
      message: String((err && err.message) || err || '').slice(0, 500),
      stack: String((err && err.stack) || err || '').slice(0, 4000),
      date: new Date().toISOString(),
    };
    const ctrl = new AbortController();
    const timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, 5000);
    fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), signal: ctrl.signal })
      .catch(function () {})
      .finally(function () { clearTimeout(timer); });
  } catch (e) {}
}
process.on('uncaughtException', (e) => logCrash('uncaught', e));
process.on('unhandledRejection', (e) => logCrash('rejection', e));
app.on('before-quit', () => { try { if (browser) browser.destroy(); } catch (e) {} try { if (floatWindow && !floatWindow.isDestroyed()) floatWindow.destroy(); } catch (e) {} try { if (globalShortcut) globalShortcut.unregisterAll(); } catch (e) {} try { if (ctx && ctx.svc) require('../../services/manager.js').stopAll(ctx.svc); } catch (e) {} });
