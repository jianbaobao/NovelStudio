'use strict';
// 冒烟测试：AI 独立服务的健康 / 模型列表 / cleanChapter 三个端点
const assert = require('assert');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { start, stop } = require('../services/ai-server.js');

(async function () {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aicsvc-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  let srv = null;
  try {
    srv = await start({ dataDir: dataDir, port: port });
    const baseUrl = 'http://127.0.0.1:' + srv.port;

    // GET /health
    const hRes = await fetch(baseUrl + '/health');
    assert.strictEqual(hRes.status, 200, '/health status');
    const h = await hRes.json();
    assert.strictEqual(h.ok, true, '/health wrapper ok');
    assert.strictEqual(h.data.ok, true, '/health data.ok');
    assert.strictEqual(h.data.service, 'ai', '/health service');
    assert.strictEqual(typeof h.data.mode, 'string', '/health mode');
    assert.strictEqual(typeof h.data.apiReady, 'boolean', '/health apiReady');
    assert.strictEqual(h.data.port, srv.port, '/health port');

    // GET /models → 返回数组
    const mRes = await fetch(baseUrl + '/models');
    assert.strictEqual(mRes.status, 200, '/models status');
    const m = await mRes.json();
    assert.strictEqual(m.ok, true, '/models wrapper ok');
    assert.ok(Array.isArray(m.data), '/models data is array');

    // POST /cleanChapter
    const cRes = await fetch(baseUrl + '/cleanChapter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'x' }),
    });
    assert.strictEqual(cRes.status, 200, '/cleanChapter status');
    const c = await cRes.json();
    assert.strictEqual(c.ok, true, '/cleanChapter wrapper ok');
    assert.strictEqual(typeof c.data, 'string', '/cleanChapter data string');
  } finally {
    if (srv) await stop();
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch (e) {}
  }
  console.log('smoke-aicsvc: all assertions passed');
})().catch(function (e) {
  console.error('smoke-aicsvc failed:', (e && e.message) || e);
  process.exit(1);
});