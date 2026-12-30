'use strict';
const path = require('path');
const assert = require('assert');

const { Kernel } = require(path.join(__dirname, '..', 'app', 'kernel.js'));
const { createAgent } = require(path.join(__dirname, '..', 'app', 'kernel', 'agent.js'));

const fakeAi = {
  mode: 'api',
  calls: 0,
  async chatTools(messages, tools, opts) {
    this.calls = (this.calls || 0) + 1;
    if ((this.calls || 0) === 1) {
      return {
        text: '我来帮你创建一个项目',
        toolCalls: [{ id: 'tc1', name: 'project_create', args: { name: '测试小说' } }],
        usage: { promptTokens: 10, completionTokens: 5 },
      };
    }
    return { text: '已为你创建项目「测试小说」。', toolCalls: [], usage: {} };
  },
};

const log = { warn: function () {}, info: function () {}, error: function () {} };

async function main() {
  const kernel = new Kernel({ settings: { get: function () { return undefined; } }, logger: log, version: '1.0.0' });

  let safeRan = false;
  kernel.register({
    id: 'project:create',
    group: 'project',
    title: '创建项目',
    desc: '新建小说项目',
    params: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    danger: 'safe',
    tags: [],
    run: async function (ctx, args, h) {
      h && h({ step: 1, text: 'creating' });
      safeRan = true;
      return { ok: true, name: args.name };
    },
  });
  let approveRan = false;
  kernel.register({
    id: 'publish:chapter',
    group: 'publish',
    title: '发布章节',
    desc: '发布章节到平台',
    params: { type: 'object', properties: {} },
    danger: 'approve',
    tags: [],
    run: async function (ctx, args, h) { approveRan = true; return { ok: true }; },
  });

  assert.strictEqual(kernel.list().length, 2);
  assert.strictEqual(kernel.list('project').length, 1);
  assert.strictEqual(kernel.list('publish')[0].run, undefined);
  assert.strictEqual(kernel.get('project:create').id, 'project:create');
  assert.strictEqual(kernel.get('nope'), null);
  try { kernel.register({ id: 'project:create', run: async function () {} }); assert.fail('应抛错'); }
  catch (e) { assert.strictEqual(e.message, '重复的能力 id：project:create'); }

  const r1 = await kernel.call('project:create', { name: 'x' });
  assert.strictEqual(safeRan, true);
  assert.deepStrictEqual(r1, { ok: true, name: 'x' });

  assert.strictEqual(kernel.approvals.length, 0);
  const p = kernel.call('publish:chapter', {});
  await new Promise(function (r) { setTimeout(r, 50); });
  assert.strictEqual(kernel.approvals.length, 1);
  assert.strictEqual(kernel.approvals[0].status, 'pending');
  assert.strictEqual(kernel.approvals[0].capId, 'publish:chapter');
  assert.deepStrictEqual(kernel.approvals[0].args, {});

  let approvalSeen = null;
  kernel.on('kernel:approval', function (a) { approvalSeen = a; });

  kernel.resolveApproval(kernel.approvals[0].id, true, 'ok');
  const r2 = await p;
  assert.strictEqual(approveRan, true);
  assert.strictEqual(kernel.approvals[0].status, 'approved');

  let progressSeen = [];
  kernel.on('kernel:progress', function (ev) { progressSeen.push(ev); });
  await kernel.call('project:create', { name: 'y' }, { onEvent: function () {} });
  assert.ok(progressSeen.length >= 1);
  assert.strictEqual(progressSeen[0].capId, 'project:create');

  let rejected = false;
  const p3 = kernel.call('publish:chapter', {});
  await new Promise(function (r) { setTimeout(r, 20); });
  const pendings = kernel.approvals.filter(function (a) { return a.capId === 'publish:chapter' && a.status === 'pending'; });
  kernel.resolveApproval(pendings[pendings.length - 1].id, false, 'no');
  try { await p3; } catch (e) { rejected = e.message === '用户拒绝了该操作'; }
  assert.strictEqual(rejected, true);

  kernel.dispose();

  const kernel2 = new Kernel({ settings: { get: function () { return undefined; } }, logger: log, version: '1.0.0' });
  kernel2.register({
    id: 'project:create',
    group: 'project',
    title: '创建项目',
    desc: '新建小说项目',
    params: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    danger: 'safe',
    tags: [],
    run: async function (ctx, args, h) { h && h({ step: 1, text: 'creating' }); return { ok: true, name: args.name }; },
  });
  const agent = createAgent(kernel2, fakeAi, log);
  const res = await agent.run({ task: '创建一个项目', onEvent: function (e) {} });
  assert.ok(res.text, '应有最终文本');
  assert.ok(Array.isArray(res.steps));
  assert.strictEqual(res.steps.length, 1);
  assert.strictEqual(res.steps[0].tool, 'project_create');
  assert.strictEqual(res.steps[0].capId, 'project:create');
  assert.strictEqual(agent.pending(), false);
  agent.cancel();
  assert.strictEqual(agent.pending(), false);

  // ============ AI 全局控制中心 ============
  function makeSettings(initial) {
    const data = JSON.parse(JSON.stringify(initial || {}));
    return {
      data: data,
      get: function (key, fallback) {
        if (key === undefined || key === '') return data;
        const parts = String(key).split('.');
        let cur = data;
        for (const p of parts) { if (cur == null) return fallback; cur = cur[p]; }
        return cur === undefined ? fallback : cur;
      },
      patch: function (patch) {
        if (patch && patch.ai) {
          data.ai = Object.assign({}, data.ai || {}, patch.ai);
          if (patch.ai.caps) data.ai.caps = Object.assign({}, patch.ai.caps);
        }
        return data;
      },
    };
  }

  const k3 = new Kernel({ settings: makeSettings({ ai: { globalEnabled: true } }), logger: log, version: '1.0.0' });
  let k3Ran = false;
  k3.register({
    id: 'proj:create',
    group: 'project',
    title: '创建项目',
    desc: '新建项目',
    danger: 'safe',
    run: async function (ctx, args, h) { k3Ran = true; return { ok: true, name: args.name }; },
  });

  // 默认全局开启 + 能力启用
  assert.strictEqual(k3.isAiEnabled(), true);
  let pol = k3.policy();
  assert.strictEqual(pol.globalEnabled, true);
  assert.strictEqual(pol.caps.length, 1);
  assert.strictEqual(pol.caps[0].enabled, true);
  assert.strictEqual(pol.caps[0].danger, 'safe');

  // 禁用单个能力 → call 抛错；重新启用 → 成功
  k3.setEnabled('proj:create', false);
  assert.strictEqual(k3.get('proj:create').enabled, false);
  let capRejected = false;
  try { await k3.call('proj:create', { name: 'a' }); } catch (e) { capRejected = /能力已禁用/.test(e.message); }
  assert.strictEqual(capRejected, true);
  k3.setEnabled('proj:create', true);
  await k3.call('proj:create', { name: 'b' });
  assert.strictEqual(k3Ran, true);

  // 全局关闭 → call 抛错；agent.run 返回友好提示
  k3.setAiEnabled(false);
  assert.strictEqual(k3.isAiEnabled(), false);
  assert.strictEqual(k3.settings.data.ai.globalEnabled, false); // 已持久化
  let globalRejected = false;
  try { await k3.call('proj:create', { name: 'c' }); } catch (e) { globalRejected = /AI 已全局关闭/.test(e.message); }
  assert.strictEqual(globalRejected, true);
  const agent3 = createAgent(k3, fakeAi, log);
  const res3 = await agent3.run({ task: 'x' });
  assert.strictEqual(res3.text, 'AI 已全局关闭。请到「AI 助手 → 控制中心」打开全局开关后重试。');
  assert.strictEqual(res3.steps.length, 0);
  assert.strictEqual(agent3.pending(), false);
  k3.setAiEnabled(true);
  assert.strictEqual(k3.settings.data.ai.globalEnabled, true);

  // 审批策略切换：safe → approve 后 call 需审批
  k3.setDanger('proj:create', 'approve');
  assert.strictEqual(k3.get('proj:create').danger, 'approve');
  assert.strictEqual(k3.settings.data.ai.caps['proj:create'].danger, 'approve');
  const pApprove = k3.call('proj:create', { name: 'd' });
  await new Promise(function (r) { setTimeout(r, 30); });
  assert.ok(k3.approvals.some(function (a) { return a.capId === 'proj:create' && a.status === 'pending'; }));
  const pend = k3.approvals.find(function (a) { return a.capId === 'proj:create' && a.status === 'pending'; });
  k3.resolveApproval(pend.id, true);
  await pApprove;

  // policy 事件在变更时触发
  let policySeen = null;
  k3.on('kernel:policy', function (p) { policySeen = p; });
  k3.setEnabled('proj:create', false);
  assert.ok(policySeen && policySeen.caps[0].enabled === false);

  k3.dispose();

  console.log('smoke-kernel: all assertions passed');
  console.log('agent.run:', JSON.stringify({ text: res.text, steps: res.steps.length }));
}

main().then(function () { process.exit(0); }).catch(function (e) { console.error('smoke-kernel FAILED:', e); process.exit(1); });

