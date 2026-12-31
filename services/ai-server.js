'use strict';
const http = require('http');
const path = require('path');
const { AI } = require('../app/ai/llm.js');
const { Settings } = require('../app/store/settings.js');
const { Logger } = require('../app/util/logger.js');

// 回调类字段不能跨进程（body 里若带这些，一律忽略并删除）
const CALLBACK_KEYS = ['onToken', 'onEvent', 'onDelta', 'onProgress', 'signal'];
const MAX_BODY = 10 * 1024 * 1024; // 10MB

let _server = null;
let _handle = null;

/** 删除无法跨进程传递的回调字段（onToken/onEvent/onDelta/onProgress/signal） */
function sanitize(opts) {
  if (!opts || typeof opts !== 'object' || Array.isArray(opts)) return opts;
  const out = {};
  for (const k of Object.keys(opts)) {
    if (CALLBACK_KEYS.indexOf(k) >= 0) continue;
    out[k] = opts[k];
  }
  return out;
}

/** 读取并解析 JSON 请求体（空 body 返回 {}） */
function readBody(req) {
  return new Promise(function (resolve, reject) {
    let raw = '';
    let settled = false;
    const done = function (fn, v) { if (!settled) { settled = true; fn(v); } };
    req.on('data', function (c) {
      if (settled) return;
      raw += c;
      if (raw.length > MAX_BODY) done(reject, new Error('请求体过大'));
    });
    req.on('end', function () {
      if (settled) return;
      if (!raw) return done(resolve, {});
      try { done(resolve, JSON.parse(raw)); }
      catch (e) { done(reject, new Error('请求体不是合法 JSON')); }
    });
    req.on('error', function (e) { done(reject, e); });
    req.on('aborted', function () { done(reject, new Error('请求已中止')); });
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

/**
 * 创建 HTTP 应用（不监听）。deps: { settings, logger, ai, port }。
 * 所有路由统一返回 { ok:true, data } / { ok:false, error }。
 */
function createApp(deps) {
  deps = deps || {};
  const ai = deps.ai;
  const logger = deps.logger || null;
  const server = http.createServer(async function (req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const method = (req.method || 'GET').toUpperCase();
      const routeKey = method + ' ' + url.pathname;
      let data;
      if (routeKey === 'GET /health') {
        let port = deps.port || 0;
        try { const a = server.address(); if (a && a.port) port = a.port; } catch (e) {}
        data = { service: 'ai', ok: true, port: port, mode: ai.mode, apiReady: ai.apiReady };
      } else if (routeKey === 'GET /models') {
        // 未配置 Key 时直接返回空数组，避免无谓的网络调用；有 Key 时返回模型 id 数组
        if (!ai.apiReady) data = [];
        else {
          const r = await ai.listModels();
          data = Array.isArray(r) ? r : (r && Array.isArray(r.models) ? r.models : []);
        }
      } else if (routeKey === 'GET /provider') {
        // 返回当前服务商配置（脱敏 apiKey），供自检/设置界面显示
        try {
          const cfg = settings.get('ai') || {};
          const cur = (Array.isArray(cfg.providers) ? cfg.providers : []).find(function (p) { return p.id === cfg.provider; }) || (Array.isArray(cfg.providers) ? cfg.providers[0] : null) || {};
          data = {
            provider: cur.id || cfg.provider || '',
            name: cur.name || cfg.providerName || '',
            model: cur.model || cfg.model || '',
            baseUrl: cur.baseUrl || cfg.baseUrl || '',
            protocol: cur.protocol || cfg.protocol || 'openai',
            hasKey: !!(cur.apiKey || cfg.apiKey),
            apiReady: !!ai.apiReady,
          };
        } catch (e) { data = { provider: '', name: '', model: '', baseUrl: '', protocol: 'openai', hasKey: false, apiReady: !!ai.apiReady }; }
      } else if (routeKey === 'POST /test') {
        const body = await readBody(req);
        data = await ai.test(body.provider);
      } else if (routeKey === 'POST /chat') {
        const body = await readBody(req);
        data = await ai.chat(sanitize(body));
      } else if (routeKey === 'POST /chatTools') {
        const body = await readBody(req);
        data = await ai.chatTools(body.messages || [], body.tools || [], sanitize(body.opts));
      } else if (routeKey === 'POST /plan') {
        const body = await readBody(req);
        data = await ai.plan(sanitize(body));
      } else if (routeKey === 'POST /chapter') {
        const body = await readBody(req);
        data = await ai.chapter(sanitize(body));
      } else if (routeKey === 'POST /analyzeMaterial') {
        const body = await readBody(req);
        data = await ai.analyzeMaterial(sanitize(body));
      } else if (routeKey === 'POST /cleanChapter') {
        const body = await readBody(req);
        data = ai.cleanChapter(body.text || '');
      } else {
        sendJson(res, 404, { ok: false, error: 'not found: ' + routeKey });
        return;
      }
      sendJson(res, 200, { ok: true, data: data });
    } catch (e) {
      const msg = (e && e.message) || String(e);
      if (logger) { try { logger.error('ai', 'route error: ' + msg); } catch (e2) {} }
      sendJson(res, 500, { ok: false, error: msg });
    }
  });
  return server;
}

/** 解析 --data-dir / --port 命令行参数 */
function parseArgv(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data-dir' && argv[i + 1] !== undefined) { out.dataDir = argv[++i]; }
    else if (a === '--port' && argv[i + 1] !== undefined) { out.port = Number(argv[++i]); }
    else if (a.indexOf('--data-dir=') === 0) { out.dataDir = a.slice('--data-dir='.length); }
    else if (a.indexOf('--port=') === 0) { out.port = Number(a.slice('--port='.length)); }
  }
  return out;
}

function resolvePort(opts) {
  if (opts && opts.port !== undefined) { const p = Number(opts.port); if (!Number.isNaN(p)) return p; }
  if (process.env.NS_AI_PORT) { const p = Number(process.env.NS_AI_PORT); if (!Number.isNaN(p)) return p; }
  return 9502;
}

/**
 * 启动 AI 独立服务：默认 dataDir=cwd/moyin-data、port=9502，仅绑定 127.0.0.1。
 * 返回 { server, port, dataDir, ai, logger, settings }。
 */
async function start(opts) {
  opts = opts || {};
  if (_server) return _handle;
  const cli = parseArgv(process.argv);
  const dataDir = opts.dataDir || cli.dataDir || process.env.NS_DATA_DIR || path.resolve(process.cwd(), 'moyin-data');
  const port = resolvePort(Object.assign({}, cli, opts));
  const logger = new Logger(path.join(dataDir, 'logs'));
  const settings = new Settings(dataDir);
  // 主进程把解密后的 API Key 经环境变量注入（settings.json 里存的是密文，服务进程无法解密）
  if (process.env.NS_AI_APIKEY) {
    try {
      const aiCfg = settings.get('ai') || {};
      aiCfg.apiKey = process.env.NS_AI_APIKEY;
      if (Array.isArray(aiCfg.providers)) {
        aiCfg.providers.forEach(function (p) { if (p) p.apiKey = process.env.NS_AI_APIKEY; });
      }
      settings.data.ai = aiCfg;
    } catch (e) {}
  }
  const ai = new AI(settings, logger);
  const server = createApp({ settings: settings, logger: logger, ai: ai, port: port });
  await new Promise(function (resolve, reject) {
    const onError = function (e) { server.removeListener('listening', onListening); reject(e); };
    const onListening = function () { server.removeListener('error', onError); resolve(); };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
  const actualPort = server.address().port;
  const handle = { server: server, port: actualPort, dataDir: dataDir, ai: ai, logger: logger, settings: settings };
  _server = server;
  _handle = handle;
  const line = 'ai-service listening on http://127.0.0.1:' + actualPort;
  console.log(line);
  try { logger.info('ai', line); } catch (e) {}
  return handle;
}

/** 停止服务（优雅退出）。 */
function stop() {
  if (!_server) return Promise.resolve();
  const s = _server;
  _server = null;
  _handle = null;
  return new Promise(function (resolve) {
    let done = false;
    const finish = function () { if (!done) { done = true; resolve(); } };
    try {
      s.close(finish);
      if (typeof s.closeAllConnections === 'function') { try { s.closeAllConnections(); } catch (e) {} }
    } catch (e) { finish(); }
    setTimeout(finish, 1000).unref();
  });
}

if (require.main === module) {
  const cli = parseArgv(process.argv);
  start(cli).catch(function (e) {
    console.error('ai-service start failed: ' + ((e && e.message) || e));
    process.exit(1);
  });
  const shutdown = function () {
    stop().then(function () { process.exit(0); }).catch(function () { process.exit(0); });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { start: start, createApp: createApp, stop: stop };