'use strict';
const path = require('path');
const { spawn } = require('child_process');
const { createClient } = require('./client.js');

const DEFAULT_PORTS = { knowledge: 9501, ai: 9502 };

function serviceScript(kind) {
  return kind === 'knowledge'
    ? path.join(__dirname, 'knowledge-server.js')
    : path.join(__dirname, 'ai-server.js');
}

async function waitHealth(client, ms) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    try { if (await client.health()) return true; } catch (e) {}
    await new Promise(function (r) { setTimeout(r, 250); });
  }
  return false;
}

function spawnService(kind, dataDir, port, extraEnv) {
  const script = serviceScript(kind);
  const portKey = 'NS_' + kind.toUpperCase() + '_PORT';
  const env = Object.assign({}, process.env, { NS_DATA_DIR: dataDir }, extraEnv || {});
  env[portKey] = String(port);
  // 在 Electron 主进程里用 ELECTRON_RUN_AS_NODE 让 electron 二进制充当 node；
  // 也允许 NS_SERVICE_NODE 显式指定系统 node。
  const nodeExe = process.env.NS_SERVICE_NODE || process.execPath;
  env.ELECTRON_RUN_AS_NODE = '1';
  const child = spawn(nodeExe, [script, '--data-dir', dataDir, '--port', String(port)], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: env,
  });
  let out = '';
  let err = '';
  child.stdout.on('data', function (d) { out += String(d); });
  child.stderr.on('data', function (d) { err += String(d); });
  child._svcOut = function () { return out; };
  child._svcErr = function () { return err; };
  return child;
}

async function startService(kind, dataDir, opts) {
  opts = opts || {};
  const port = opts.port || DEFAULT_PORTS[kind];
  const child = spawnService(kind, dataDir, port, opts.env);
  const baseUrl = 'http://127.0.0.1:' + port;
  const client = createClient(baseUrl, { timeout: 60000 });
  const ok = await waitHealth(client, opts.healthMs || 6000);
  if (!ok) {
    try { child.kill(); } catch (e) {}
    return { ok: false, client: client, child: child, error: '服务未就绪（端口 ' + port + '）：' + String(child._svcErr() || 'timeout') };
  }
  return { ok: true, client: client, child: child, port: port, baseUrl: baseUrl };
}

async function startAll(dataDir, opts) {
  opts = opts || {};
  // 并行拉起两个服务，缩短启动时间（原先串行最坏 ~6s → ~3s）
  const [knowledge, ai] = await Promise.all([
    startService('knowledge', dataDir, opts.knowledge),
    startService('ai', dataDir, opts.ai),
  ]);
  return { knowledge: knowledge, ai: ai };
}

function stopService(svc) {
  if (svc && svc.child) {
    try { svc.child.kill(); } catch (e) {}
    try { if (svc.child.stdout) svc.child.stdout.destroy(); } catch (e) {}
    try { if (svc.child.stderr) svc.child.stderr.destroy(); } catch (e) {}
  }
}

function stopAll(svc) {
  if (!svc) return Promise.resolve();
  const kids = [];
  if (svc.knowledge && svc.knowledge.child) kids.push(svc.knowledge.child);
  if (svc.ai && svc.ai.child) kids.push(svc.ai.child);
  for (const k of kids) { stopService({ child: k }); }
  return Promise.all(kids.map(function (k) {
    return new Promise(function (res) {
      if (k.exitCode !== null || k.signalCode !== null) return res();
      k.once('exit', function () { res(); });
      setTimeout(function () { res(); }, 1500);
    });
  }));
}

module.exports = { startAll: startAll, startService: startService, stopAll: stopAll, stopService: stopService, DEFAULT_PORTS: DEFAULT_PORTS };