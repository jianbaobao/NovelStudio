'use strict';

/**
 * knowledge-server.js —— 知识库独立服务（不依赖 Electron，可直接用 node 运行）
 *
 * 包装现有 TrainingDB 与 KnowledgeIndex，暴露一组 JSON 路由 + 一个 SSE 事件流。
 * 只绑定 127.0.0.1，通过 --data-dir / --port 或 NS_DATA_DIR / NS_KNOWLEDGE_PORT 配置。
 */
const http = require('http');
const path = require('path');
const fs = require('fs');

const { Logger } = require('../app/util/logger.js');
const { Settings } = require('../app/store/settings.js');
const { TrainingDB } = require('../app/store/training.js');
const { KnowledgeIndex } = require('../app/store/knowledge.js');

const HOST = '127.0.0.1';

/* ------------------------------------------------------------------
 * 配置解析：优先级 调用参数(opts) > 命令行参数 > 环境变量 > 默认值
 * ------------------------------------------------------------------ */
function parseCli(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-dir' && argv[i + 1] !== undefined) { out.dataDir = argv[i + 1]; i++; }
    else if (a === '--port' && argv[i + 1] !== undefined) { out.port = Number(argv[i + 1]); i++; }
    else if (a.startsWith('--data-dir=')) out.dataDir = a.slice('--data-dir='.length);
    else if (a.startsWith('--port=')) out.port = Number(a.slice('--port='.length));
  }
  return out;
}

function resolveOpts(overrides) {
  overrides = overrides || {};
  const cli = parseCli(process.argv.slice(2));
  const dataDir = overrides.dataDir || cli.dataDir || process.env.NS_DATA_DIR || path.join(process.cwd(), 'moyin-data');
  let port = 9501;
  if (overrides.port !== undefined) port = overrides.port;
  else if (cli.port !== undefined) port = cli.port;
  else if (process.env.NS_KNOWLEDGE_PORT !== undefined) port = Number(process.env.NS_KNOWLEDGE_PORT);
  return { dataDir: path.resolve(dataDir), port: Number(port) };
}

/* ------------------------------------------------------------------
 * 工具
 * ------------------------------------------------------------------ */
function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
  };
}

function send(res, status, obj) {
  const payload = JSON.stringify(obj);
  res.writeHead(status, Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, cors()));
  res.end(payload);
}

function readJson(req) {
  return new Promise(function (resolve, reject) {
    let raw = '';
    req.on('data', function (c) {
      raw += c;
      if (raw.length > 64 * 1024 * 1024) { req.destroy(); reject(new Error('请求体过大')); }
    });
    req.on('end', function () {
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (e) { reject(new Error('无效 JSON：' + e.message)); }
    });
    req.on('error', reject);
  });
}

/* ------------------------------------------------------------------
 * SSE：把 training / knowledge 的 'change' 事件转发为 data: 行
 * ------------------------------------------------------------------ */
function sse(req, res, ctx) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
  });
  res.write('retry: 1000\n\n');
  function onTraining(e) { res.write('data: ' + JSON.stringify({ source: 'training', type: e.type, id: e.id }) + '\n\n'); }
  function onKnowledge(e) { res.write('data: ' + JSON.stringify({ source: 'knowledge', type: e.type, id: e.id }) + '\n\n'); }
  ctx.training.on('change', onTraining);
  ctx.knowledge.on('change', onKnowledge);
  req.on('close', function () {
    ctx.training.removeListener('change', onTraining);
    ctx.knowledge.removeListener('change', onKnowledge);
  });
}

/* ------------------------------------------------------------------
 * 路由表：method + 正则 + handler(ctx, match, query, body)
 * ------------------------------------------------------------------ */
function buildRoutes() {
  return [
    ['GET', /^\/health$/, function (ctx) {
      return { service: 'knowledge', ok: true, port: ctx.port, docs: ctx.training.docs.length, kbFiles: ctx.knowledge.stats().files };
    }],
    ['GET', /^\/training\/list$/, function (ctx) { return ctx.training.list(); }],
    ['GET', /^\/training\/search$/, function (ctx, m, q) {
      return ctx.training.search(q.get('q') || '', { k: Number(q.get('k')) || 8, category: q.get('category') || undefined });
    }],
    ['GET', /^\/training\/references$/, function (ctx, m, q) {
      return ctx.training.references({ genre: q.get('genre') || '', count: Number(q.get('count')) || 4, extraQuery: q.get('extraQuery') || '' });
    }],
    ['GET', /^\/training\/manifest$/, function (ctx) { return ctx.training.ensureIndexManifest(); }],
    ['GET', /^\/training\/([^/]+)\/chunks$/, function (ctx, m) { return ctx.training.chunks(m[1]); }],
    ['GET', /^\/training\/([^/]+)$/, function (ctx, m) {
      const d = ctx.training.get(m[1]);
      if (!d) { const e = new Error('文档不存在'); e.status = 404; throw e; }
      return d;
    }],
    ['POST', /^\/training\/import$/, function (ctx, m, q, body) { return ctx.training.importText(body); }],
    ['POST', /^\/training\/importFiles$/, function (ctx, m, q, body) { return ctx.training.importFiles(body.list || []); }],
    ['POST', /^\/training\/remove$/, function (ctx, m, q, body) { return ctx.training.remove(body.id); }],
    ['POST', /^\/training\/build$/, function (ctx) {
      ctx.training.buildIndexAsync().catch(function () {});
      return { building: true };
    }],
    ['GET', /^\/knowledge\/listRoots$/, function (ctx) { return ctx.knowledge.listRoots(); }],
    ['POST', /^\/knowledge\/addRoot$/, function (ctx, m, q, body) { return ctx.knowledge.addRoot(body.dir, body.name); }],
    ['POST', /^\/knowledge\/removeRoot$/, function (ctx, m, q, body) { return ctx.knowledge.removeRoot(body.id); }],
    ['POST', /^\/knowledge\/scan$/, function (ctx, m, q, body) { return ctx.knowledge.scan(body || {}); }],
    ['GET', /^\/knowledge\/search$/, function (ctx, m, q) {
      return ctx.knowledge.search(q.get('q') || '', { k: Number(q.get('k')) || 20, category: q.get('category') || undefined });
    }],
    ['GET', /^\/knowledge\/snippets$/, function (ctx, m, q) {
      return ctx.knowledge.snippets(q.get('fileId') || '', q.get('query') || '', Number(q.get('maxChars')) || 400);
    }],
    ['GET', /^\/knowledge\/references$/, function (ctx, m, q) {
      return ctx.knowledge.references({ genre: q.get('genre') || '', query: q.get('query') || '', count: Number(q.get('count')) || 3 });
    }],
    ['GET', /^\/knowledge\/stats$/, function (ctx) { return ctx.knowledge.stats(); }],
    ['GET', /^\/knowledge\/list$/, function (ctx) { return ctx.knowledge.list({}); }],
  ];
}

function handle(req, res, ctx) {
  let u;
  try { u = new URL(req.url, 'http://' + HOST); }
  catch (e) { return send(res, 400, { ok: false, error: '无效 URL' }); }
  const method = (req.method || 'GET').toUpperCase();

  if (method === 'OPTIONS') {
    res.writeHead(204, cors());
    res.end();
    return;
  }
  if (method === 'GET' && u.pathname === '/events') {
    sse(req, res, ctx);
    return;
  }

  const routes = ctx.routes;
  (async function () {
    let body = {};
    if (method === 'POST') body = await readJson(req);
    for (let i = 0; i < routes.length; i++) {
      const m = routes[i];
      if (m[0] !== method) continue;
      const match = u.pathname.match(m[1]);
      if (!match) continue;
      const data = await m[2](ctx, match, u.searchParams, body);
      return send(res, 200, { ok: true, data: data === undefined ? null : data });
    }
    return send(res, 404, { ok: false, error: '未找到接口：' + method + ' ' + u.pathname });
  })().catch(function (e) {
    const status = e && e.status ? e.status : 400;
    return send(res, status, { ok: false, error: (e && e.message) || String(e) });
  });
}

/* ------------------------------------------------------------------
 * createApp / start / stop
 * ------------------------------------------------------------------ */
function createApp(opts) {
  const cfg = resolveOpts(opts);
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  const logger = new Logger(path.join(cfg.dataDir, 'logs'));
  const settings = new Settings(cfg.dataDir);
  const training = new TrainingDB(cfg.dataDir, logger, settings);
  const knowledge = new KnowledgeIndex(cfg.dataDir, logger, settings);
  const ctx = { logger: logger, settings: settings, training: training, knowledge: knowledge, port: cfg.port, dataDir: cfg.dataDir, routes: buildRoutes() };
  const server = http.createServer(function (req, res) { handle(req, res, ctx); });
  server._ctx = ctx;
  server.port = cfg.port;
  server.dataDir = cfg.dataDir;
  return server;
}

let activeServer = null;
let shuttingDown = false;

function start(opts) {
  const server = createApp(opts);
  const ctx = server._ctx;
  return new Promise(function (resolve, reject) {
    function onError(err) { server.removeListener('listening', onListening); reject(err); }
    function onListening() {
      server.removeListener('error', onError);
      const actual = server.address() && server.address().port;
      ctx.port = actual;
      server.port = actual;
      activeServer = server;
      const line = 'knowledge-service listening on http://' + HOST + ':' + actual;
      process.stdout.write(line + '\n');
      resolve({ server: server, port: actual, training: ctx.training, knowledge: ctx.knowledge, logger: ctx.logger, settings: ctx.settings });
    }
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(ctx.port, HOST);
  });
}

function stop() {
  const s = activeServer;
  if (!s) return Promise.resolve();
  activeServer = null;
  return new Promise(function (resolve) {
    if (typeof s.closeAllConnections === 'function') { try { s.closeAllConnections(); } catch (e) {} }
    if (typeof s.closeIdleConnections === 'function') { try { s.closeIdleConnections(); } catch (e) {} }
    s.close(function () { resolve(); });
  });
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  stop().then(function () { process.exit(0); });
  setTimeout(function () { process.exit(0); }, 2000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

if (require.main === module) {
  start().catch(function (e) { console.error(e && e.stack || e); process.exit(1); });
}

module.exports = { start: start, createApp: createApp, stop: stop };