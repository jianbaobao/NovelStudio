'use strict';
// 性能基准：node tools/bench.cjs [知识库目录]
// 输出各环节耗时，用于对比优化前后。
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'app');
const core = require(path.join(APP, 'util', 'core.js'));

function now() { return Number(process.hrtime.bigint()) / 1e6; }
function mem() { return Math.round(process.memoryUsage().heapUsed / 1048576); }

function makeText(chars, seed) {
  const pool = ['夜','风','雪','刀','城','灯','影','江','湖','剑','心','梦','雨','血','光','门','客','酒','马','山'];
  let s = '';
  let x = seed || 12345;
  while (s.length < chars) {
    x = (x * 1103515245 + 12345) % 2147483648;
    s += pool[x % pool.length];
    if (x % 11 === 0) s += '，';
    if (x % 97 === 0) s += '。\n';
  }
  return s.slice(0, chars);
}

const results = [];
function report(name, ms, extra) {
  results.push({ name: name, ms: Math.round(ms * 10) / 10, extra: extra || '' });
  console.log(String(name).padEnd(28) + String(Math.round(ms) + 'ms').padStart(9) + (extra ? '   ' + extra : ''));
}

/** 3 次取中位数：本机常有后台占用，单次数字抖动大 */
function median3(fn) {
  const xs = [];
  for (let i = 0; i < 3; i++) {
    const t = now();
    fn();
    xs.push(now() - t);
  }
  xs.sort(function (a, b) { return a - b; });
  return xs[1];
}

(async function main() {
  console.log('墨引 · 性能基准  ' + new Date().toLocaleString('zh-CN'));
  console.log('Node ' + process.version + '  heap ' + mem() + 'MB\n');

  const big = makeText(400000, 7);
  const toks = core.tokenize(big);
  report('tokenize 40 万字', median3(function () { core.tokenize(big); }), toks.length + ' tokens');
  report('countWords 20×2 万字', median3(function () {
    for (let i = 0; i < 20; i++) core.countWords(big.slice(i * 1000, i * 1000 + 20000));
  }));

  const Settings = require(path.join(APP, 'store', 'settings.js')).Settings;
  const TrainingDB = require(path.join(APP, 'store', 'training.js')).TrainingDB;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ns-bench-'));
  const settings = new Settings(path.join(tmp, 'data'));
  const db = new TrainingDB(path.join(tmp, 'data'), null, settings);
  const docs = 40;
  for (let i = 0; i < docs; i++) {
    db.importText({ name: 'doc' + i + '.txt', content: makeText(12000, i + 1) });
  }
  report('训练库建索引 40 篇/48 万字', median3(function () { db.buildIndex(); }), db.index.meta.length + ' chunks');
  report('训练库检索 50 次', median3(function () {
    for (let i = 0; i < 50; i++) db.search('夜风刀光江湖剑', { k: 8 });
  }));

  const { KnowledgeIndex } = require(path.join(APP, 'store', 'knowledge.js'));
  const kbDir = process.argv[2];
  if (kbDir && fs.existsSync(kbDir)) {
    const knowledge = new KnowledgeIndex(path.join(tmp, 'data'), null, settings);
    knowledge.addRoot(kbDir, 'bench');
    const t0 = now();
    const res = await knowledge.scan({});
    report('知识库扫描 ' + res.files + ' 文件', now() - t0, Math.round(res.chars / 10000) + ' 万字');
    const heapAfterScan = mem();
    report('知识库检索 20 次', median3(function () {
      for (let i = 0; i < 20; i++) knowledge.search('黄金三章 爽点 节奏', { k: 10 });
    }), 'heap ' + heapAfterScan + 'MB');
  } else {
    console.log('（跳过知识库扫描：未传目录参数）');
  }

  console.log('\nheap 末值 ' + mem() + 'MB');
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
})();
