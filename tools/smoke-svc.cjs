'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const assert = require('assert');

const { startAll, stopAll } = require(path.join(__dirname, '..', 'services', 'manager.js'));
const { createAiAdapter, createTrainingAdapter, createKnowledgeAdapter } = require(path.join(__dirname, '..', 'services', 'adapters.js'));

async function main() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'moyin-svcsmoke-'));
  // 用随机端口避免与运行中的实例/其他冒烟冲突
  const kport = 20000 + Math.floor(Math.random() * 20000);
  const aport = kport + 1000;
  const svc = await startAll(dataDir, { knowledge: { port: kport, healthMs: 4000 }, ai: { port: aport, healthMs: 4000 } });
  try {
    assert.strictEqual(svc.knowledge.ok, true, 'knowledge 服务应就绪');
    assert.strictEqual(svc.ai.ok, true, 'ai 服务应就绪');

    const training = createTrainingAdapter(svc.knowledge.client);
    const knowledge = createKnowledgeAdapter(svc.knowledge.client);
    const ai = createAiAdapter(svc.ai.client);

    // 健康
    assert.strictEqual(await svc.knowledge.client.health(), true);
    assert.strictEqual(await svc.ai.client.health(), true);
    assert.strictEqual(await ai.refreshHealth(), true);
    assert.strictEqual(ai.apiReady, false); // 无 Key 配置

    // 训练库：导入 + 列表 + 检索 + 引用
    const doc = await training.importText({ name: '测试', content: '第一章 起点\n这是正文内容，讲主角觉醒。\n主角获得金手指。' });
    assert.ok(doc && doc.id, '导入应返回文档');
    const list = await training.list();
    assert.strictEqual(list.length, 1);
    const hits = await training.search('觉醒', { k: 5 });
    assert.ok(Array.isArray(hits), '检索返回数组');
    const refs = await training.references({ genre: '都市异能', count: 2 });
    assert.ok(Array.isArray(refs), '引用返回数组');

    // 知识库：stats + references（无挂载目录时为空数组）
    const st = await knowledge.stats();
    assert.ok(st, 'kb stats 返回对象');
    const kbrefs = await knowledge.references({ genre: '都市异能', query: '金手指', count: 2 });
    assert.ok(Array.isArray(kbrefs), 'kb 引用返回数组');

    // AI：cleanChapter（无需真实 API）
    const cleaned = await ai.cleanChapter('  第一段  \n\n第二段  ');
    assert.strictEqual(typeof cleaned, 'string');

    console.log('smoke-svc: all assertions passed');
    console.log('knowledge list=' + list.length + ' searchHits=' + hits.length + ' refs=' + refs.length + ' kbStats=' + JSON.stringify(st));
  } finally {
    await stopAll(svc);
  }
}

main().then(function () { /* 让事件循环自然退出，避免 libuv 强制退出断言 */ }).catch(function (e) { console.error('smoke-svc FAILED:', e); process.exit(1); });