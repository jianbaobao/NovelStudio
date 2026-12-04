'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme } = require('electron');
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
const { MockHost } = require('../mock/mockhost.js');
const { Publisher } = require('../publish/publisher.js');
const { JobRunner } = require('../jobs/runner.js');

const APP_ROOT = path.join(__dirname, '..', '..');
const RENDERER = path.join(__dirname, '..', 'renderer');
const isMac = process.platform === 'darwin';

let mainWindow = null;
let dbWindow = null;
let browser = null;
let mockHost = null;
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

function bootstrap() {
  const dir = dataDir();
  const logger = new Logger(path.join(dir, 'logs'));
  const settings = new Settings(dir);
  const projects = new ProjectStore(dir);
  const training = new TrainingDB(dir, logger, settings);
  const knowledge = new KnowledgeIndex(dir, logger, settings);
  const updater = new Updater({ current: app.getVersion() });
  const ai = new AI(settings, logger);
  const writer = new Writer({ ai, projects, training, knowledge, settings, logger });
  const publisher = new Publisher({ settings, projects, logger, shotDir: path.join(dir, 'shots') });
  const deps = {
    logger, settings, projects, training, knowledge, ai, writer, publisher, updater, dir,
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
  runner.on('update', pushJob);
  runner.on('job:event', (e) => send('job:event', e));
  deps.runner = runner;
  mockHost = new MockHost(logger);
  ctx = deps;
  logger.onLine((line) => send('log:line', line));
  training.on('change', () => broadcast('db:changed', {}));
  projects.on('change', (e) => send('project:changed', e));
  return deps;
}

async function ensureMock() {
  if (!mockHost) return null;
  if (mockHost.server) return mockHost.url();
  const port = Number(ctx.settings.get('sites.mock.port', 7788));
  const url = await mockHost.start(port, ctx.dir);
  ctx.settings.patch({ sites: { mock: { baseUrl: url } } });
  ctx.logger.info('mock', '沙盒作者后台已启动：' + url);
  return url;
}

async function ensureSiteTab(key, pathname) {
  const existing = Array.from(browser.tabs.values()).find(t => t.site === key);
  if (existing) { browser.activate(existing.id); return existing; }
  const cfg = ctx.settings.get('sites.' + key, {}) || {};
  let url;
  if (key === 'mock') url = (await ensureMock()) + (pathname || '/login');
  else url = String(cfg.baseUrl || '').replace(/\/+$/, '') + (pathname || cfg.loginPath || '/');
  const tab = browser.create({ url: url, site: key, partition: 'persist:' + key, title: cfg.name || key });
  await new Promise(r => setTimeout(r, 700));
  return tab;
}

async function getDriver(projectId, platform, onEvent) {
  const key = platform || 'mock';
  let cfg = ctx.settings.get('sites.' + key, null);
  if (!cfg) throw new Error('未配置平台：' + key);
  let baseUrl = cfg.baseUrl;
  if (key === 'mock') { baseUrl = await ensureMock(); }

  const existing = Array.from(browser.tabs.values()).find(t => t.site === key);
  let tab = existing;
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
    },
  });
  mainWindow.loadFile(path.join(RENDERER, 'index.html'));
  mainWindow.once('ready-to-show', () => { mainWindow.show(); });

  browser = new BrowserManager({ window: mainWindow, settings: ctx.settings, logger: ctx.logger });
  browser.on('state', (s) => send('browser:state', s));

  const persist = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const b = mainWindow.getBounds();
    ctx.settings.patch({ ui: { windowBounds: b } });
  };
  mainWindow.on('resize', () => { persist(); });
  mainWindow.on('move', () => { persist(); });
  mainWindow.on('closed', () => { mainWindow = null; });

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
    },
  });
  dbWindow.loadFile(path.join(RENDERER, 'db.html'));
  dbWindow.once('ready-to-show', () => dbWindow.show());
  dbWindow.on('closed', () => { dbWindow = null; });
}

function registerIpc() {
  const handle = (ch, fn) => ipcMain.handle(ch, async (ev, payload) => {
    try { return { ok: true, data: await fn(payload) }; }
    catch (e) { ctx && ctx.logger.error('ipc', ch + ': ' + e.message); return { ok: false, error: e.message }; }
  });

  handle('app:init', async () => ({
    version: app.getVersion(),
    dataDir: ctx.dir,
    settings: ctx.settings.get(),
    projects: ctx.projects.list(),
    aiMode: ctx.ai.mode,
    apiReady: ctx.ai.apiReady,
    mockUrl: mockHost && mockHost.server ? mockHost.url() : '',
  }));

  handle('settings:get', () => ctx.settings.get());
  handle('ai:presets', () => require('../ai/providers.js').PRESETS);
  handle('ai:test', async (p) => ctx.ai.test(p && p.provider));
  handle('ai:models', async (p) => ctx.ai.listModels(p && p.provider));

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
    if (site === 'mock') url = (await ensureMock()) + (p.path || '/');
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
    const res = await drv.cleanDrafts(words);
    return res;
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
    return out;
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
    return out;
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
    return out;
  });

  handle('db:analyze', async (id) => {
    const doc = await ctx.training.analyzeWithAI(id, ctx.ai);
    return doc;
  });
  handle('db:analyzeAll', async () => {
    const list = ctx.training.list().filter(d => d.engine !== 'api');
    const done = [];
    for (const d of list) {
      try { done.push(await ctx.training.analyzeWithAI(d.id, ctx.ai)); } catch (e) { ctx.logger.warn('db', '分析失败：' + e.message); }
    }
    return done;
  });
  handle('db:remove', (id) => { ctx.training.remove(id); kickIndex(); return true; });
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
  handle('kb:remove', (id) => { ctx.knowledge.removeRoot(id); broadcast('kb:changed', {}); return true; });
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
  handle('app:mockToggle', async (on) => {
    if (on) { const u = await ensureMock(); return { running: true, url: u }; }
    if (mockHost) { mockHost.stop(); }
    return { running: false, url: '' };
  });
  handle('app:mockReset', async () => { if (mockHost) { mockHost.reset(); return true; } return false; });
  handle('app:readImage', (fp) => {
    try {
      if (!fp || !fs.existsSync(fp)) return '';
      const buf = fs.readFileSync(fp);
      return 'data:image/png;base64,' + buf.toString('base64');
    } catch (e) { return ''; }
  });
  handle('app:mockState', async () => (mockHost ? mockHost.state : null));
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
      const prov = ctx.ai.current && ctx.ai.current();
      const ok = !!(prov && prov.baseUrl && prov.model && (prov.apiKey || prov.protocol === 'offline' || /ollama|localhost|127.0.0.1/.test(String(prov.baseUrl))));
      add('AI 服务配置', ok, prov ? (prov.name + ' · ' + prov.model + (ok ? '' : '（缺 Key 或地址，将走离线引擎）')) : '未配置');
    } catch (e) { add('AI 服务配置', false, e.message); }

    // 4) 训练库
    try {
      const docs = ctx.training.list() || [];
      add('训练数据库', true, docs.length + ' 篇素材');
    } catch (e) { add('训练数据库', false, e.message); }

    // 5) 知识库挂载
    try {
      const roots = (ctx.knowledge && ctx.knowledge.listRoots && ctx.knowledge.listRoots()) || [];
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
  handle('app:quit', () => { setTimeout(() => app.quit(), 400); return true; });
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

app.whenReady().then(async () => {
  nativeTheme.themeSource = 'dark';
  bootstrap();
  registerIpc();
  createMainWindow();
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
            const para = '雨点砸在铁皮上，声音密得像有人在屋顶上撒豆子。陆昭把手里的票根又看了一遍，上面印着的时间已经过去了十七分钟。';
            let body = '';
            while (body.replace(/\s/g, '').length < 1200) body += para;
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
  ensureMock().catch(() => {});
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
        dump({ ok: false, fatal: 'e2e 超时（' + budgetMs + 'ms）' });
        app.exit(4);
      }, budgetMs);
      if (watchdog.unref) watchdog.unref();
      // 收集渲染进程的 JS 报错：界面里出现未捕获异常也算失败
      const consoleErrors = [];
      mainWindow.webContents.on('console-message', function (e, level, message) {
        if (level >= 3 && message) consoleErrors.push(String(message).slice(0, 200));
      });
      mainWindow.webContents.once('did-finish-load', () => {
        runE2E({ app: app, mainWindow: mainWindow, ctx: ctx, getMock: () => mockHost, browser: browser, ensureMock: ensureMock })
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

app.on('window-all-closed', () => { if (!isMac) app.quit(); });
app.on('before-quit', () => { try { if (browser) browser.destroy(); } catch (e) {} try { if (mockHost) mockHost.stop(); } catch (e) {} });
