'use strict';

/**
 * smoke-kvcsvc.cjs —— 知识库独立服务冒烟测试（不依赖 Electron）
 *
 * 用临时目录 + OS 分配端口启动服务，跑一遍核心路由断言。
 * 全部通过打印 'smoke-kvcsvc: all assertions passed'，失败 exit 1。
 */
const os = require('os');
const path = require('path');
const { start, stop } = require('../services/knowledge-server.js');

function assert(cond, msg) {
  if (!cond) throw new Error('断言失败: ' + msg);
}

async function main() {
  const dataDir = path.join(os.tmpdir(), 'moyin-kvsmoke-' + Date.now());

  // 捕获启动行（start 会向 process.stdout 输出一次 listening 行）
  let captured = '';
  const origWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = function (chunk, enc, cb) {
    captured += String(chunk);
    return origWrite(chunk, enc, cb);
  };

  let inst = null;
  try {
    inst = await start({ dataDir: dataDir, port: 0 });
    const base = 'http://127.0.0.1:' + inst.port;

    async function get(p) { const r = await fetch(base + p); return r.json(); }
    async function post(p, body) {
      const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      return r.json();
    }

    // 1. /health
    const health = await get('/health');
    assert(health.ok === true, 'GET /health 返回 ok:true');
    assert(health.data && health.data.service === 'knowledge', 'health.data.service === knowledge');
    assert(health.data.docs === 0, 'health.data.docs === 0');
    assert(health.data.kbFiles === 0, 'health.data.kbFiles === 0');
    assert(health.data.port === inst.port, 'health.data.port 等于实际端口');

    // 2. 启动行输出
    assert(captured.indexOf('knowledge-service listening on http://127.0.0.1:' + inst.port) >= 0, '启动行已输出到 stdout');

    // 3. 导入
    const imp = await post('/training/import', { name: '测试', content: '第一章 起点\n这是正文内容' });
    assert(imp.ok === true, 'POST /training/import 返回 ok:true');
    assert(imp.data && imp.data.id, 'import 返回 data.id 存在');
    const id = imp.data.id;

    // 4. 列表
    const list = await get('/training/list');
    assert(list.ok === true, 'GET /training/list 返回 ok:true');
    assert(Array.isArray(list.data) && list.data.length === 1, 'GET /training/list 返回 1 条');

    // 5. 检索
    const search = await get('/training/search?q=' + encodeURIComponent('起点'));
    assert(search.ok === true, 'GET /training/search 返回 ok:true');
    assert(Array.isArray(search.data) && search.data.length >= 1, 'GET /training/search?q=起点 至少 1 条');

    // 6. chunks 与 get
    const getRes = await get('/training/' + id);
    assert(getRes.ok === true && getRes.data && getRes.data.id === id, 'GET /training/:id 返回该文档');
    const chunks = await get('/training/' + id + '/chunks');
    assert(chunks.ok === true && Array.isArray(chunks.data) && chunks.data.length >= 1, 'GET /training/:id/chunks 返回片段');

    // 7. knowledge stats
    const stats = await get('/knowledge/stats');
    assert(stats.ok === true, 'GET /knowledge/stats 返回 ok:true');
    assert(stats.data && typeof stats.data.files === 'number', 'stats.data.files 是数字');

    // 8. SSE：连接 /events 应收到 'retry:' 首行
    const sseRes = await fetch(base + '/events');
    const reader = sseRes.body.getReader();
    const first = await reader.read();
    const sseText = new TextDecoder().decode(first.value || new Uint8Array());
    assert(sseRes.status === 200 && sseText.indexOf('retry: 1000') >= 0, 'GET /events 返回 SSE 头');
    await reader.cancel().catch(function () {});
    if (sseRes.body && typeof sseRes.body.cancel === 'function') await sseRes.body.cancel().catch(function () {});

    // 9. 404 兜底
    const nf = await get('/nope');
    assert(nf.ok === false, '未知路由返回 ok:false');
  } finally {
    if (inst) await stop().catch(function () {});
    process.stdout.write = origWrite;
  }

  console.log('smoke-kvcsvc: all assertions passed');
}

main().catch(function (e) {
  console.error('smoke-kvcsvc: FAILED - ' + (e && e.message || e));
  process.exit(1);
});