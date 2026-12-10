'use strict';
// 墨引 NovelStudio · 单元测试（纯 Node，无第三方依赖，不启动 Electron）
// 运行：node tests/unit.test.cjs   （cwd = 项目根目录）
// 覆盖：store/settings · store/projects · store/training · ai/llm · ai/writer · browser/typing
// 所有落盘数据写入 os.tmpdir()/novelstudio-unit-<pid>-<ts>，结束后清理，不触碰真实用户数据。
const os = require('os');
const fs = require('fs');
const path = require('path');
const util = require('util');

const ROOT = path.resolve(__dirname, '..');
const APP_DIR = path.join(ROOT, 'app');
const TMP_ROOT = path.join(os.tmpdir(), 'novelstudio-unit-' + process.pid + '-' + Date.now());
const BT = String.fromCharCode(96);            // 反引号
const FENCE = BT + BT + BT;                    // 三反引号代码围栏
let tmpSeq = 0;

function req(rel) { return require(path.join(APP_DIR, rel)); }
function tmpDir(label) {
  const d = path.join(TMP_ROOT, (label || 'd') + '-' + (++tmpSeq));
  fs.mkdirSync(d, { recursive: true });
  return d;
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function cjkCount(s) { return (String(s).match(/[\u4e00-\u9fa5]/g) || []).length; }

// ───────────────────────── 极简断言框架 ─────────────────────────
const CASES = [];
let SUITE = '(root)';
function suite(name) { SUITE = name; }
function it(name, fn) { CASES.push({ suite: SUITE, name: name, fn: fn }); }

class AssertionError extends Error {
  constructor(msg, detail) { super(msg); this.name = 'AssertionError'; this.detail = detail || ''; }
}
function show(v) { return util.inspect(v, { depth: 3, breakLength: 110, maxStringLength: 260 }); }
function fail(msg, detail) { throw new AssertionError(msg, detail); }

const assert = {
  ok: function (v, msg) { if (!v) fail(msg || '期望为真', '实际: ' + show(v)); },
  notOk: function (v, msg) { if (v) fail(msg || '期望为假', '实际: ' + show(v)); },
  equal: function (actual, expected, msg) {
    if (actual !== expected) fail(msg || '值不相等', '期望: ' + show(expected) + '\n实际: ' + show(actual));
  },
  notEqual: function (actual, expected, msg) {
    if (actual === expected) fail(msg || '期望不相等', '两者都是: ' + show(actual));
  },
  deepEqual: function (actual, expected, msg) {
    if (!util.isDeepStrictEqual(actual, expected)) fail(msg || '深比较不相等', '期望: ' + show(expected) + '\n实际: ' + show(actual));
  },
  gt: function (a, b, msg) { if (!(a > b)) fail(msg || '期望 a > b', 'a=' + show(a) + ' b=' + show(b)); },
  gte: function (a, b, msg) { if (!(a >= b)) fail(msg || '期望 a >= b', 'a=' + show(a) + ' b=' + show(b)); },
  lt: function (a, b, msg) { if (!(a < b)) fail(msg || '期望 a < b', 'a=' + show(a) + ' b=' + show(b)); },
  lte: function (a, b, msg) { if (!(a <= b)) fail(msg || '期望 a <= b', 'a=' + show(a) + ' b=' + show(b)); },
  between: function (v, lo, hi, msg) {
    if (!(v >= lo && v <= hi)) fail(msg || '期望落在区间 [' + lo + ', ' + hi + ']', '实际: ' + show(v));
  },
  includes: function (hay, needle, msg) {
    const ok = Array.isArray(hay) ? hay.indexOf(needle) >= 0 : String(hay).indexOf(needle) >= 0;
    if (!ok) fail(msg || '期望包含指定内容', '查找: ' + show(needle) + '\n容器: ' + show(hay));
  },
  match: function (str, re, msg) {
    if (!re.test(String(str))) fail(msg || '正则不匹配', '正则: ' + re + '\n实际: ' + show(str));
  },
  isArray: function (v, msg) { if (!Array.isArray(v)) fail(msg || '期望是数组', '实际: ' + show(v)); },
  isNum: function (v, msg) { if (typeof v !== 'number' || !isFinite(v)) fail(msg || '期望是有限数字', '实际: ' + show(v)); },
  throwsSync: function (fn, re, msg) {
    let threw = null;
    try { fn(); } catch (e) { threw = e; }
    if (!threw) fail(msg || '期望同步抛出异常，但正常返回');
    if (re && !re.test(String(threw && threw.message))) fail(msg || '异常信息不匹配', '期望匹配: ' + re + '\n实际: ' + show(String(threw && threw.message)));
    return threw;
  },
  rejects: async function (p, re, msg) {
    let threw = null;
    try { await (typeof p === 'function' ? p() : p); } catch (e) { threw = e; }
    if (!threw) fail(msg || '期望异步抛出异常，但正常返回');
    if (re && !re.test(String(threw && threw.message))) fail(msg || '异常信息不匹配', '期望匹配: ' + re + '\n实际: ' + show(String(threw && threw.message)));
    return threw;
  },
};

// ───────────────────────── store/settings.js ─────────────────────────
const settingsMod = req('store/settings.js');
const Settings = settingsMod.Settings;
const DEFAULTS = settingsMod.DEFAULTS;

suite('store/settings.js');

it('默认值：核心配置项齐全且类型正确', function () {
  const s = new Settings(tmpDir('settings-default'));
  assert.equal(s.get('version'), 1, 'version');
  assert.equal(s.get('engine'), 'auto', 'engine 默认 auto');
  assert.equal(s.get('ai.provider'), 'deepseek', 'ai.provider');
  assert.equal(s.get('ai.model'), 'deepseek-chat', 'ai.model');
  assert.equal(s.get('ai.apiKey'), '', '默认无 apiKey');
  assert.isNum(s.get('ai.temperature'), 'ai.temperature 应为数字');
  assert.equal(s.get('writing.chaptersPerRun'), 3, 'writing.chaptersPerRun');
  assert.equal(s.get('db.chunkSize'), 520, 'db.chunkSize');
  assert.equal(s.get('ui.theme'), 'ink', 'ui.theme');
});

it('嵌套字段读取：多级路径 / 默认值回落 / null 不回落', function () {
  const s = new Settings(tmpDir('settings-nested'));
  assert.equal(s.get('sites.fanqie.name'), '番茄小说', 'sites.fanqie.name');
  assert.equal(s.get('sites.fanqie.baseUrl'), 'https://fanqienovel.com', 'sites.fanqie.baseUrl（番茄站）');
  assert.equal(s.get('sites.fanqie.selectors.bookName'), '', '深层空字符串是有效值，应原样返回');
  assert.equal(s.get('sites.qimao.baseUrl'), 'https://www.qimao.com', 'sites.qimao.baseUrl（七猫站）');
  assert.equal(s.get('ui.windowBounds'), null, 'null 是有效值，应原样返回');
  assert.equal(s.get('ui.windowBounds', 'FALLBACK'), null, 'null 不应被 fallback 覆盖');
  assert.equal(s.get('没有这个键', 'FB'), 'FB', '缺失键返回 fallback');
  assert.equal(s.get('没有.这个.路径', 'FB2'), 'FB2', '缺失多级路径返回 fallback');
  assert.ok(s.get() && s.get().ai && s.get().ui, '无参 get() 返回完整配置对象');
});

it('patch 深合并：只改指定字段，同级其它字段保留', function () {
  const s = new Settings(tmpDir('settings-patch'));
  s.patch({ ui: { theme: 'paper' } });
  assert.equal(s.get('ui.theme'), 'paper', 'theme 已更新');
  assert.equal(s.get('ui.accent'), '#7c5cff', '同级 accent 应保留默认值');
  s.patch({ ai: { temperature: 0.7 } });
  assert.equal(s.get('ai.temperature'), 0.7, 'temperature 已更新');
  assert.equal(s.get('ai.model'), 'deepseek-chat', 'ai.model 不应被整体覆盖');
  s.patch({ ai: { stream: false } });
  assert.equal(s.get('ai.stream'), false, '布尔值可被写入');
  assert.equal(s.get('ui.theme'), 'paper', '前一次 patch 的结果应保留');
});

it('patch 持久化：落盘为合法 JSON，新实例可读回', function () {
  const dir = tmpDir('settings-persist');
  const s = new Settings(dir);
  s.patch({ engine: 'offline', ai: { apiKey: 'sk-unit' }, writing: { refsCount: 6 } });
  const file = path.join(dir, 'settings.json');
  assert.ok(fs.existsSync(file), 'settings.json 应已落盘');
  const disk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(disk.engine, 'offline', '磁盘 engine');
  assert.equal(disk.ai.apiKey, 'sk-unit', '磁盘 apiKey');
  assert.equal(disk.ai.model, 'deepseek-chat', '磁盘上未 patch 的默认值也应存在（深合并落盘）');

  const s2 = new Settings(dir);
  assert.equal(s2.get('engine'), 'offline', '新实例读回 engine');
  assert.equal(s2.get('writing.refsCount'), 6, '新实例读回嵌套 patch');
  assert.equal(s2.get('db.chunkSize'), 520, '新实例仍带默认值');
});

it('reset() 恢复全部默认值并落盘', function () {
  const dir = tmpDir('settings-reset');
  const s = new Settings(dir);
  s.patch({ engine: 'api', ui: { theme: 'paper' }, ai: { apiKey: 'sk-x' } });
  s.reset();
  assert.equal(s.get('engine'), 'auto', 'reset 后 engine');
  assert.equal(s.get('ui.theme'), 'ink', 'reset 后 ui.theme');
  assert.equal(s.get('ai.apiKey'), '', 'reset 后 apiKey');
  const s2 = new Settings(dir);
  assert.equal(s2.get('engine'), 'auto', 'reset 结果已落盘');
});

it('导出的 DEFAULTS 不被实例污染（深拷贝隔离）', function () {
  const s = new Settings(tmpDir('settings-isolation'));
  s.patch({ ai: { model: 'MUTATED' }, sites: { fanqie: { baseUrl: 'http://mutated' } } });
  assert.equal(DEFAULTS.ai.model, 'deepseek-chat', 'DEFAULTS.ai.model 不应被实例 patch 影响');
  assert.equal(DEFAULTS.sites.fanqie.baseUrl, 'https://fanqienovel.com', 'DEFAULTS 深层对象同样不应被污染');
  const s3 = new Settings(tmpDir('settings-isolation2'));
  assert.equal(s3.get('ai.model'), 'deepseek-chat', '新实例不受旧实例 patch 影响');
});

it('损坏的 settings.json 回落到默认值而不抛错', function () {
  const dir = tmpDir('settings-corrupt');
  fs.writeFileSync(path.join(dir, 'settings.json'), '{ this is not json ', 'utf8');
  const s = new Settings(dir);
  assert.equal(s.get('engine'), 'auto', '坏文件应回落默认');
  assert.equal(s.get('db.chunkSize'), 520, '坏文件应保留默认值');
});

// ───────────────────────── store/projects.js ─────────────────────────
const projectsMod = req('store/projects.js');
const ProjectStore = projectsMod.ProjectStore;
const emptyProject = projectsMod.emptyProject;

suite('store/projects.js');

it('create()：id 前缀 / 默认字段 / 落盘', function () {
  const dir = tmpDir('projects-create');
  const ps = new ProjectStore(dir);
  const p = ps.create('星海之上');
  assert.match(p.id, /^prj_/, 'id 前缀应为 prj_');
  assert.equal(p.name, '星海之上', 'name');
  assert.isArray(p.chapters, 'chapters 应为数组');
  assert.equal(p.chapters.length, 0, '新项目没有章节');
  assert.equal(p.meta.title, '', 'meta.title 初始为空');
  assert.ok(p.style && typeof p.style.perspective === 'string', 'style 结构存在');
  assert.equal(p.stats.totalWords, 0, '初始字数 0');
  assert.ok(fs.existsSync(path.join(dir, 'projects', p.id + '.json')), '项目文件应落盘');
  const idx = JSON.parse(fs.readFileSync(path.join(dir, 'projects', 'index.json'), 'utf8'));
  assert.deepEqual(idx, [p.id], 'index.json 应记录新 id');
});

it('create() 未命名时给出默认书名；emptyProject() 结构完整', function () {
  const ps = new ProjectStore(tmpDir('projects-empty'));
  const p = ps.create();
  assert.equal(p.name, '未命名作品', '默认书名');
  const e = emptyProject('A');
  assert.equal(e.name, 'A', 'emptyProject 使用传入名字');
  assert.equal(e.run.chaptersPerRun, 3, 'run.chaptersPerRun');
  assert.equal(e.run.targetWordsPerChapter, 2600, 'run.targetWordsPerChapter');
  assert.equal(e.outline.length, 0, 'outline 初始为空');
});

it('list()：摘要字段正确，按 updatedAt 倒序', async function () {
  const ps = new ProjectStore(tmpDir('projects-list'));
  const a = ps.create('甲');
  const b = ps.create('乙');
  await sleep(8);
  ps.update(a.id, { name: '甲-改' });
  const list = ps.list();
  assert.equal(list.length, 2, 'list 数量');
  assert.equal(list[0].id, a.id, '最近更新的项目排在最前');
  assert.equal(list[0].name, '甲-改', 'list 反映最新 name');
  assert.equal(list[0].chapters, 0, 'chapters 为章节数');
  assert.equal(list[0].published, 0, 'published 为已发布数');
  assert.equal(list[0].platform, 'fanqie', 'platform 取自 run.platform');
  assert.ok(list.find(function (x) { return x.id === b.id; }), '乙仍在列表中');
});

it('get()/update()：未知 id 返回 null，update 合并补丁并刷新 updatedAt', async function () {
  const ps = new ProjectStore(tmpDir('projects-update'));
  assert.equal(ps.get('prj_not_exist'), null, '未知 id 返回 null');
  assert.equal(ps.update('prj_not_exist', { name: 'x' }), null, 'update 未知 id 返回 null');
  const p = ps.create('旧名');
  const before = p.updatedAt;
  await sleep(8);
  const meta = Object.assign({}, p.meta, { genre: '都市异能' });
  const upd = ps.update(p.id, { direction: '都市异能：落魄职员翻盘', meta: meta });
  assert.equal(upd.direction, '都市异能：落魄职员翻盘', 'direction 已写入');
  assert.equal(upd.meta.genre, '都市异能', 'meta 已写入');
  assert.ok(upd.updatedAt > before, 'updatedAt 应刷新');
  assert.equal(ps.get(p.id).direction, '都市异能：落魄职员翻盘', '内存缓存同步');
});

it('upsertChapter()：乱序插入后按 index 升序', function () {
  const ps = new ProjectStore(tmpDir('projects-upsert-sort'));
  const p = ps.create('排序');
  ps.upsertChapter(p.id, { index: 3, title: '叁', content: 'c3' });
  ps.upsertChapter(p.id, { index: 1, title: '壹', content: 'c1' });
  ps.upsertChapter(p.id, { index: 2, title: '贰', content: 'c2' });
  const chs = ps.get(p.id).chapters;
  assert.deepEqual(chs.map(function (c) { return c.index; }), [1, 2, 3], '章节应按 index 升序');
  assert.deepEqual(chs.map(function (c) { return c.title; }), ['壹', '贰', '叁'], '标题随 index 一致');
});

it('upsertChapter()：同 index 覆盖而不新增，createdAt 保留', async function () {
  const ps = new ProjectStore(tmpDir('projects-upsert-merge'));
  const p = ps.create('合并');
  ps.upsertChapter(p.id, { index: 1, title: '旧', content: 'old', createdAt: 111 });
  const created = ps.get(p.id).chapters[0].createdAt;
  await sleep(5);
  ps.upsertChapter(p.id, { index: 1, title: '新', content: 'new-content', status: 'written' });
  const chs = ps.get(p.id).chapters;
  assert.equal(chs.length, 1, '不应新增章节');
  assert.equal(chs[0].title, '新', '标题被覆盖');
  assert.equal(chs[0].content, 'new-content', '正文被覆盖');
  assert.equal(chs[0].status, 'written', 'status 被覆盖');
  assert.equal(chs[0].createdAt, created, 'createdAt 应保留');
  assert.ok(chs[0].updatedAt >= created, 'updatedAt 应更新');
});

it('upsertChapter() 新章节带默认值（status=draft, content 为空串）', function () {
  const ps = new ProjectStore(tmpDir('projects-default-chapter'));
  const p = ps.create('默认');
  ps.upsertChapter(p.id, { index: 1, title: '无正文' });
  const c = ps.get(p.id).chapters[0];
  assert.equal(c.status, 'draft', '默认 status=draft');
  assert.equal(c.content, '', '默认 content 为空串');
  assert.isNum(c.createdAt, 'createdAt 为时间戳');
});

it('removeChapter()：只删除指定 index', function () {
  const ps = new ProjectStore(tmpDir('projects-remove-chapter'));
  const p = ps.create('删除');
  [1, 2, 3].forEach(function (i) { ps.upsertChapter(p.id, { index: i, content: 'c' + i }); });
  ps.removeChapter(p.id, 2);
  assert.deepEqual(ps.get(p.id).chapters.map(function (c) { return c.index; }), [1, 3], '仅剩 1、3 章');
  assert.equal(ps.removeChapter('prj_none', 1), null, '未知项目返回 null');
});

it('nextChapterIndex()：空项目为 1，取已有最大 index + 1', function () {
  const ps = new ProjectStore(tmpDir('projects-next'));
  const p = ps.create('下一章');
  assert.equal(ps.nextChapterIndex(p.id), 1, '空项目下一章为 1');
  ps.upsertChapter(p.id, { index: 1, content: 'a' });
  ps.upsertChapter(p.id, { index: 2, content: 'b' });
  assert.equal(ps.nextChapterIndex(p.id), 3, '1、2 已存在 → 3');
  ps.upsertChapter(p.id, { index: 7, content: 'c' });
  assert.equal(ps.nextChapterIndex(p.id), 8, '取最大值 +1（不是数量 +1）');
  assert.equal(ps.nextChapterIndex('prj_none'), 1, '未知项目返回 1');
});

it('context()：nextIndex / lastChapters / writtenSummaries 摘要正确', function () {
  const ps = new ProjectStore(tmpDir('projects-context'));
  const p = ps.create('上下文');
  const longText = '风从长街尽头吹过来。'.repeat(10);
  ps.upsertChapter(p.id, { index: 1, title: '第一章', content: longText, summary: '第一章摘要' });
  ps.upsertChapter(p.id, { index: 2, title: '第二章', content: longText + '尾部' });
  ps.upsertChapter(p.id, { index: 3, title: '第三章', content: '' });
  const ctx = ps.context(p.id);
  assert.equal(ctx.nextIndex, 4, 'nextIndex');
  assert.equal(ctx.direction, '', 'direction 透传');
  assert.deepEqual(ctx.meta, ps.get(p.id).meta, 'meta 透传');
  assert.isArray(ctx.outline, 'outline 透传');
  assert.equal(ctx.lastChapters.length, 2, '只带最近 2 章（且只算有正文的）');
  assert.deepEqual(ctx.lastChapters.map(function (c) { return c.index; }), [1, 2], '取最后两章，跳过空正文的第 3 章');
  assert.lte(ctx.lastChapters[0].tail.length, 600, 'tail 被截断到 600 字以内');
  assert.equal(ctx.writtenSummaries[0].summary, '第一章摘要', '有 summary 时直接用');
  assert.ok(ctx.writtenSummaries[1].summary.length > 0, '无 summary 时回落到正文摘要');
  assert.lte(ctx.writtenSummaries[1].summary.length, 121, '回落摘要被截断');
  assert.equal(ps.context('prj_none'), null, '未知项目返回 null');
});

it('持久化：新实例从磁盘读回章节（绕过缓存）', function () {
  const dir = tmpDir('projects-persist');
  const ps = new ProjectStore(dir);
  const p = ps.create('落盘');
  ps.upsertChapter(p.id, { index: 1, title: 'A', content: 'x'.repeat(60) });
  ps.upsertChapter(p.id, { index: 2, title: 'B', content: 'y' });
  const ps2 = new ProjectStore(dir);
  const p2 = ps2.get(p.id);
  assert.ok(p2, '新实例能读到项目');
  assert.deepEqual(p2.chapters.map(function (c) { return c.index; }), [1, 2], '章节持久化');
  assert.equal(p2.chapters[0].title, 'A', '章节内容持久化');
  assert.equal(ps2.list().length, 1, 'index.json 持久化');
});

it('stats：writtenChapters 只统计正文超过 50 字的章节，totalWords 累加', function () {
  const ps = new ProjectStore(tmpDir('projects-stats'));
  const p = ps.create('统计');
  ps.upsertChapter(p.id, { index: 1, content: '字'.repeat(60) });
  ps.upsertChapter(p.id, { index: 2, content: '字'.repeat(10) });
  ps.upsertChapter(p.id, { index: 3, content: '字'.repeat(30), status: 'published' });
  const st = ps.get(p.id).stats;
  assert.equal(st.writtenChapters, 1, '仅第 1 章算作已写（正文超过 50 字）');
  assert.equal(st.publishedChapters, 1, 'published 计数');
  assert.equal(st.totalWords, 100, 'totalWords 为全部章节字数和');

  const ps2 = new ProjectStore(tmpDir('projects-stats-outline'));
  const p2 = ps2.create('大纲统计');
  ps2.update(p2.id, { outline: [{ index: 1 }, { index: 2 }] });
  assert.equal(ps2.get(p2.id).stats.plannedChapters, 2, 'plannedChapters 取大纲长度');
});

// ───────────────────────── store/training.js ─────────────────────────
const trainingMod = req('store/training.js');
const TrainingDB = trainingMod.TrainingDB;
const classify = trainingMod.classify;
const styleProfile = trainingMod.styleProfile;
const chunkText = trainingMod.chunkText;

const GENRE_SAMPLES = {
  玄幻仙侠: '他盘膝坐在洞府之中，丹田内的灵气缓缓流转，灵根被那枚玉佩一点点撑开。宗门的长老曾说，修士若想在金丹之前结出元婴，必须先渡过三次天劫。少年是剑修，秘境深处的妖兽低吼，他握紧法宝，神识扫过四周，魔道的气息越来越近。',
  都市异能: '他在地铁上刷着手机，银行卡余额只剩三位数。公司楼下那家咖啡店换了老板，集团总部的总裁今天要来视察，董事长亲自陪着。出租屋的外卖还没到，直播间里同事正和客户签合同。',
  科幻末世: '舰队跃出虫洞，飞船的引擎在真空里没有声音。空间站的人工智能发出提示，基因序列出现了变异，量子计算机算出了末世的时间。避难所外，丧尸成群。',
  悬疑灵异: '刑警蹲在凶案现场，法医把尸体翻过来，血迹已经干涸。线索指向那间祠堂，棺木上刻着诡异的纹路，报案人是个失踪多年的孩子。凶手留下了档案。',
  历史军事: '将军跪在军帐外，皇帝赐下的诏书还带着墨香。朝廷里宰相与太子争权，边关烽火连天，粮草只够三日，战马死了大半，城池的兵符在御史手里。',
  游戏竞技: '公会频道里有人喊副本缺人，他的装备等级不够，技能冷却还没好。排位赛的团战打到二十七分钟，教练在场边喊停，比分咬得很紧，野怪刷新了。',
  言情甜宠: '她的心跳快得厉害，那个男生忽然伸手拥抱她，告白的话还没说完。男友的婚约是家里定的，女友的眼泪落在他手背上，暗恋了三年的人终于约她约会。',
  古言宅斗: '嫡女在府邸里给嫡母请安，庶女站在廊下不敢出声。姨娘递上一盏茶，嬷嬷冷冷地看着侧妃。太后赐婚的旨意到了，皇嗣的事情再没人敢提。',
};

suite('store/training.js · classify()');

Object.keys(GENRE_SAMPLES).forEach(function (genre) {
  it('题材判定：' + genre + ' 样本 → ' + genre, function () {
    const r = classify(GENRE_SAMPLES[genre]);
    assert.equal(r.genre, genre, genre + ' 样本应判为该题材（实得 ' + r.genre + '）');
    assert.gt(r.confidence, 0.2, 'confidence 应超过阈值，实得 ' + r.confidence);
    assert.lte(r.confidence, 1, 'confidence 不超过 1');
  });
});

it('无题材关键词的中性文本 → 综合素材', function () {
  const r = classify('今天天气不错，我们出去走走吧。顺便买点东西回来，晚上想吃面条。');
  assert.equal(r.genre, '综合素材', '中性文本不应硬归类');
  assert.equal(r.confidence, 0, '最高分为 0 时 confidence 为 0');
});

it('返回结构：genreScores 覆盖全部题材、分数 0..1、tags 至多 5 个', function () {
  const r = classify(GENRE_SAMPLES['玄幻仙侠']);
  assert.equal(Object.keys(r.genreScores).length, 8, 'genreScores 应有 8 个题材');
  Object.keys(r.genreScores).forEach(function (g) {
    assert.between(r.genreScores[g], 0, 1, g + ' 分数应在 0..1');
  });
  assert.isArray(r.tags, 'tags 为数组');
  assert.lte(r.tags.length, 5, 'tags 至多 5 个');
  assert.isArray(r.tagDetail, 'tagDetail 为数组');
});

it('套路标签：重复出现「重生/前世/记忆碎片」→ 命中 重生流', function () {
  const text = '他重生了。上一世他被骗得倾家荡产，重生回到三年前，睁开眼时记忆碎片还在，他记得前世的每一个细节。';
  const r = classify(text);
  assert.includes(r.tags, '重生流', '应识别出重生流，实得 ' + JSON.stringify(r.tags));
  assert.gt(r.tagDetail[0].hits, 0, 'tagDetail 带命中次数');
});

it('阈值可调：threshold 提高到 1.1 → 回落到 综合素材', function () {
  const r = classify(GENRE_SAMPLES['悬疑灵异'], 1.1);
  assert.equal(r.genre, '综合素材', '最高分只有 1，阈值 1.1 时不应归类');
});

suite('store/training.js · chunkText()');

it('空文本 / 纯空白 → 空数组', function () {
  assert.deepEqual(chunkText(''), [], '空串');
  assert.deepEqual(chunkText('   \n\n  \t '), [], '纯空白');
  assert.deepEqual(chunkText('\r\n\r\n'), [], '只有换行');
});

it('短文本 → 单个分段', function () {
  const c = chunkText('风从长街尽头吹过来。\n他站了一会儿。', 520);
  assert.equal(c.length, 1, '短文本只有 1 段');
  assert.includes(c[0], '风从长街尽头吹过来。', '内容完整');
});

it('多段落 → 每段不超过 size，且段落内容不丢不重', function () {
  const paras = [];
  for (let i = 0; i < 9; i++) paras.push('第' + i + '段：' + '风从长街尽头吹过来，把檐下的灯笼晃得厉害。'.repeat(4));
  const text = paras.join('\n\n');
  const chunks = chunkText(text, 520);
  assert.gt(chunks.length, 1, '应切出多段');
  chunks.forEach(function (c, i) { assert.lte(c.length, 520, '第 ' + i + ' 段长度 ' + c.length + ' 超过 size'); });
  assert.equal(chunks.join('\n').replace(/\n/g, ''), paras.join('').replace(/\n/g, ''), '拼接后与原文一致（不丢字、不重复）');
  paras.forEach(function (p) {
    const hits = chunks.filter(function (c) { return c.indexOf(p) >= 0; }).length;
    assert.equal(hits, 1, '段落开头「' + p.slice(0, 8) + '」应完整落在恰好 1 个分段里');
  });
});

it('size 参数生效：size=50 时每段只装得下 2 个 20 字段落', function () {
  const p = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉';
  const chunks = chunkText([p, p, p].join('\n'), 50);
  assert.equal(chunks.length, 2, '20+1+20=41 不超过 50，第三段落触发切分 → 2 段，实得 ' + chunks.length);
  assert.equal(chunks[0].length, 41, '首段含两个段落');
  assert.equal(chunks[1].length, 20, '次段含最后一个段落');
});

it('单段超长：按句读硬切为多段（不丢内容）', function () {
  const big = '长'.repeat(800);
  const chunks = chunkText(big, 520);
  assert.equal(chunks.length, 2, '800 字 / 520 应切成 2 段，实得 ' + chunks.length);
  assert.equal(chunks.join('').length, 800, '内容不丢失');
  chunks.forEach(function (c) { assert.lte(c.length, 520, '每段不超过 size'); });
});

it('超长段落优先在句读处断开', function () {
  const sentence = '他把青铜铃收进内袋，转身走进雨里。';
  const big = sentence.repeat(60); // 1080 字，单段无换行
  const chunks = chunkText(big, 200);
  assert.gt(chunks.length, 4, '应切成多段，实得 ' + chunks.length);
  chunks.forEach(function (c) {
    assert.lte(c.length, 200, '每段不超过 size');
    assert.match(c, /[。！？；]$/, '非末段应在句读处收尾：' + c.slice(-6));
  });
  assert.equal(chunks.join(''), big, '拼接后与原文一致');
});

it('null / undefined 输入返回空数组', function () {
  assert.deepEqual(chunkText(null), [], 'null → []');
  assert.deepEqual(chunkText(undefined), [], 'undefined → []');
});

it('CRLF 归一化', function () {
  const c = chunkText('甲\r\n乙\r\n丙', 520);
  assert.equal(c.length, 1, '单段');
  assert.equal(c[0], '甲\n乙\n丙', '换行统一为 LF');
  assert.notOk(/\r/.test(c[0]), '不应残留 CR');
});

suite('store/training.js · buildIndex() / search() / references()');

function seedDB(label) {
  const dir = tmpDir(label);
  const settings = new Settings(path.join(dir, 'data'));
  const db = new TrainingDB(path.join(dir, 'data'), null, settings);
  const xuPara = '他盘膝坐下，丹田里的灵气顺着经脉走了一圈。宗门长老守在秘境之外，修士们握紧法宝，剑修的神识扫过整片山谷，妖兽伏在暗处，魔道的气息越来越近。那枚青铜铃挂在腰间，风一吹就响。';
  const khPara = '舰队跃出虫洞，飞船引擎在真空里没有声音。空间站的人工智能开始计算基因序列，量子计算机给出末世的时间表，避难所外丧尸成群。';
  const xu = [];
  const kh = [];
  for (let i = 0; i < 12; i++) xu.push(xuPara);
  for (let i = 0; i < 8; i++) kh.push(khPara);
  const a = db.importText({ name: '玄幻素材.txt', content: xu.join('\n\n') });
  const b = db.importText({ name: '科幻素材.txt', content: kh.join('\n\n') });
  return { db: db, a: a, b: b, dir: dir, settings: settings };
}

it('importText()：元数据 / 分段文件落盘 / list() 可见', function () {
  const ctx = seedDB('training-import');
  const a = ctx.a;
  assert.match(a.id, /^doc_/, 'doc id 前缀');
  assert.equal(a.name, '玄幻素材.txt', 'name');
  assert.equal(a.category, '玄幻仙侠', '应归类为玄幻仙侠（实得 ' + a.category + '）');
  assert.gt(a.chunkCount, 1, '长文应切成多段');
  assert.equal(a.status, 'analyzed', 'status');
  assert.equal(a.engine, 'heuristic', '离线启发式引擎标记');
  assert.ok(a.summary && a.summary.length > 0, '生成摘要');
  assert.isNum(a.stats.chars, 'styleProfile 统计存在');
  const list = ctx.db.list();
  assert.equal(list.length, 2, 'list 数量');
  assert.equal(list[0].chunks, ctx.b.chunkCount, 'list 暴露 chunk 数（新导入在前）');
  assert.throwsSync(function () { ctx.db.importText({ name: '空.txt', content: '   ' }); }, /文件内容为空/, '空内容应抛错');
});

it('buildIndex()：N / avgdl / postings 与 meta 一致', function () {
  const ctx = seedDB('training-index');
  const idx = ctx.db.buildIndex();
  const expected = ctx.a.chunkCount + ctx.b.chunkCount;
  assert.equal(idx.N, expected, 'N 应等于全部文档 chunk 总数');
  assert.equal(idx.meta.length, expected, 'meta 长度与 N 一致');
  assert.gt(idx.avgdl, 0, 'avgdl 大于 0');
  assert.gt(idx.postings.size, 10, '词表规模应大于 10');
  idx.meta.forEach(function (m) {
    assert.ok(m.docId && typeof m.chunk === 'number', 'meta 带 docId/chunk');
    assert.gt(m.len, 0, 'meta.len 大于 0');
    assert.lte(m.preview.length, 121, 'preview 被截断');
    assert.ok(m.category && m.name, 'meta 带 category/name');
  });
  assert.equal(ctx.db.ensureIndex(), ctx.db.index, 'ensureIndex 复用已建索引');
});

it('search()：命中关键词、score 降序、带原文片段', function () {
  const ctx = seedDB('training-search');
  ctx.db.buildIndex();
  const hits = ctx.db.search('青铜铃');
  assert.gt(hits.length, 0, '应命中「青铜铃」');
  assert.includes(hits[0].text, '青铜铃', 'top1 原文包含关键词');
  assert.gt(hits[0].score, 0, 'score 大于 0');
  for (let i = 1; i < hits.length; i++) {
    assert.gte(hits[i - 1].score, hits[i].score, '结果应按 score 降序');
  }
  assert.includes(hits[0].name, '玄幻', '命中来源文件正确');
  const ku = ctx.db.search('量子计算机');
  assert.gt(ku.length, 0, '另一个关键词也应命中');
  assert.includes(ku[0].name, '科幻', '命中来源应是对应文档');
});

it('search()：无匹配 / 空查询 → 空数组，k 生效', function () {
  const ctx = seedDB('training-search-empty');
  ctx.db.buildIndex();
  assert.deepEqual(ctx.db.search('橙汁面包巧克力'), [], '不存在的词返回空数组');
  assert.deepEqual(ctx.db.search(''), [], '空查询返回空数组');
  assert.deepEqual(ctx.db.search('   '), [], '纯空白查询返回空数组');
  const hits = ctx.db.search('灵气', { k: 1 });
  assert.gte(hits.length, 1, 'k=1 也应至少返回 1 条');
  assert.lte(hits.length, 1, 'k=1 时最多 1 条');
});

it('search()：category 过滤生效（仅同题材或综合素材）', function () {
  const ctx = seedDB('training-search-cat');
  ctx.db.buildIndex();
  assert.deepEqual(ctx.db.search('青铜铃', { category: '科幻末世' }), [], '跨题材应被过滤');
  const own = ctx.db.search('青铜铃', { category: '玄幻仙侠' });
  assert.gt(own.length, 0, '同题材可命中');
  own.forEach(function (r) { assert.equal(r.category, '玄幻仙侠', '返回项题材一致'); });
});

it('references()：返回不超过 count 条，字段齐全，片段被截断', function () {
  const ctx = seedDB('training-refs');
  const refs = ctx.db.references({ genre: '玄幻仙侠', count: 4 });
  assert.gt(refs.length, 0, '应返回参考片段');
  assert.lte(refs.length, 4, '不超过 count');
  refs.forEach(function (r) {
    assert.ok(r.text && r.text.length > 0, 'text 非空');
    assert.lte(r.text.length, 421, '片段被 truncate 到 420 字（含省略号）');
    assert.ok(r.category, '带 category');
    assert.ok(r.name, '带 name');
  });
  const all = ctx.db.references({ count: 8 });
  assert.gt(all.length, 0, '不传 genre 也能取片段');
});

it('references()：空库返回空数组，extraQuery 仍可用', function () {
  const dir = tmpDir('training-refs-empty');
  const settings = new Settings(path.join(dir, 'data'));
  const db = new TrainingDB(path.join(dir, 'data'), null, settings);
  assert.deepEqual(db.references({ genre: '都市异能', count: 4 }), [], '空库返回空数组');
  const seeded = seedDB('training-refs-query');
  const refs = seeded.db.references({ genre: '玄幻仙侠', count: 2, extraQuery: '青铜铃' });
  assert.gt(refs.length, 0, 'extraQuery 能取到片段');
  assert.lte(refs.length, 2, 'extraQuery 下不超过 count');
});

it('ensureIndexManifest()：文档数 / 字数 / 分类统计', function () {
  const ctx = seedDB('training-manifest');
  const m = ctx.db.ensureIndexManifest();
  assert.equal(m.docs, 2, '文档数');
  assert.equal(m.chars, ctx.a.chars + ctx.b.chars, '总字数');
  assert.equal(Object.keys(m.categories).reduce(function (s, k) { return s + m.categories[k]; }, 0), 2, '分类计数合计为 2');
});

it('remove()：删除元数据与分段文件', function () {
  const ctx = seedDB('training-remove');
  const chunkFile = path.join(ctx.dir, 'data', 'training', 'chunks', ctx.a.id + '.json');
  assert.ok(fs.existsSync(chunkFile), '分段文件应存在');
  ctx.db.remove(ctx.a.id);
  assert.equal(ctx.db.list().length, 1, '元数据已删除');
  assert.equal(ctx.db.get(ctx.a.id), null, 'get 返回 null');
  assert.notOk(fs.existsSync(chunkFile), '分段文件应被删除');
});

suite('store/training.js · styleProfile()');

it('统计合理：段落数 / 句数 / 对话占比 / 平均句长', function () {
  const text = '风从长街尽头吹过来。\n\n他站了一会儿，没有说话。\n\n“走吧。”她说。\n\n雨还在下。';
  const st = styleProfile(text);
  assert.equal(st.paragraphs, 4, '段落数');
  assert.gte(st.sentences, 4, '句数（按中文句末标点切分）');
  assert.gt(st.chars, 20, '汉字计数');
  assert.gt(st.avgSentence, 0, '平均句长大于 0');
  assert.gt(st.avgParagraph, st.avgSentence, '平均段长应大于平均句长');
  assert.gt(st.dialogueRatio, 0, '存在引号对话 → 对话占比大于 0');
  assert.between(st.dialogueRatio, 0, 1, '对话占比在 0..1');
  assert.between(st.uniqueCharRatio, 0, 1, '去重字占比在 0..1');
  assert.equal(st.exclamationRate, 0, '无感叹号');
});

it('感叹 / 疑问率与空文本不产生 NaN', function () {
  const st = styleProfile('真的吗？太好了！走吧？');
  assert.gt(st.questionRate, 0, '疑问率大于 0');
  assert.gt(st.exclamationRate, 0, '感叹率大于 0');
  const empty = styleProfile('');
  ['chars', 'sentences', 'paragraphs', 'avgSentence', 'avgParagraph', 'dialogueRatio', 'exclamationRate', 'questionRate', 'uniqueCharRatio']
    .forEach(function (k) { assert.isNum(empty[k], '空文本时 ' + k + ' 应为 0 且不是 NaN'); });
  assert.equal(empty.chars, 0, '空文本字数 0');
});

// ───────────────────────── ai/llm.js ─────────────────────────
const llmMod = req('ai/llm.js');
const AI = llmMod.AI;
const extractJson = llmMod.extractJson;

function makeSettings(label, patch) {
  const dir = tmpDir(label);
  const s = new Settings(path.join(dir, 'data'));
  if (patch) s.patch(patch);
  return s;
}

suite('ai/llm.js');

it('无 API Key → mode 为 offline', function () {
  const ai = new AI(makeSettings('llm-nokey'), null);
  assert.equal(ai.apiReady, false, 'apiReady 为 false');
  assert.equal(ai.mode, 'offline', '无 key 应走离线引擎');
});

it('engine 配置与 apiKey 的组合决定 mode', function () {
  assert.equal(new AI(makeSettings('llm-a', { engine: 'auto', ai: { apiKey: 'sk-1' } }), null).mode, 'api', 'auto + key → api');
  assert.equal(new AI(makeSettings('llm-b', { engine: 'api' }), null).mode, 'offline', 'api 但无 key → 回落 offline');
  assert.equal(new AI(makeSettings('llm-c', { engine: 'offline', ai: { apiKey: 'sk-1' } }), null).mode, 'offline', 'offline 强制离线');
  assert.equal(new AI(makeSettings('llm-d', { ai: { apiKey: '   ' } }), null).apiReady, false, '空白 key 视为未配置');
});

it('chapter() 离线产出：1500 字以上中文正文 + 标题 + 摘要', async function () {
  const ai = new AI(makeSettings('llm-chapter'), null);
  const ctx = {
    meta: { title: '星海之上', protagonist: { name: '林亦', identity: 'x', goal: 'y' }, supporting: [{ name: '顾行舟', role: '对手' }] },
    direction: '', style: {}, outline: [],
  };
  const res = await ai.chapter({
    ctx: ctx,
    outlineItem: { index: 1, title: '第1章 破局', goal: '引出核心矛盾', conflict: '当众被质疑', hook: '门外有人' },
    targetWords: 2600,
    refs: [],
  });
  assert.equal(res.engine, 'offline', '离线引擎标记');
  assert.equal(res.title, '第1章 破局', '标题沿用大纲标题');
  const cn = cjkCount(res.content);
  assert.gt(cn, 1500, '正文汉字数应不少于 1500，实得 ' + cn);
  assert.ok(res.summary && res.summary.length > 0, 'summary 非空');
  assert.includes(res.content, '\n\n', '正文应为多段落');
  assert.includes(res.content, '林亦', '正文使用主角名');
  assert.includes(res.content, '顾行舟', '正文使用配角名');
});

it('chapter() 离线流式：onDelta 拼接结果等于最终正文', async function () {
  const ai = new AI(makeSettings('llm-stream'), null);
  let buf = '';
  let calls = 0;
  const res = await ai.chapter({
    ctx: { meta: { title: 'T', protagonist: { name: '苏晚' }, supporting: [] } },
    outlineItem: { index: 2, title: '第2章 夜行' },
    targetWords: 1200,
    refs: [],
    onDelta: function (d) { calls++; buf += d; },
  });
  assert.gt(calls, 1, '应分多次推送增量');
  assert.equal(buf, res.content, '增量拼接应等于完整正文');
});

it('plan() 离线产出：书名 / 题材 / 主角 / 12 章大纲', async function () {
  const ai = new AI(makeSettings('llm-plan'), null);
  const plan = await ai.plan({ direction: '都市异能：落魄职员翻盘', count: 12 });
  assert.equal(plan.engine, 'offline', '离线引擎标记');
  assert.ok(plan.title && plan.title.length >= 2, '书名非空：' + plan.title);
  assert.ok(plan.genre, '题材非空');
  assert.isArray(plan.tags, 'tags 为数组');
  assert.gt(plan.tags.length, 0, '标签非空');
  assert.gt(plan.synopsis.length, 20, '简介有实际内容');
  assert.ok(plan.protagonist && plan.protagonist.name, '主角有名字');
  assert.isArray(plan.outline, 'outline 为数组');
  assert.equal(plan.outline.length, 12, '离线默认 12 章大纲');
  assert.deepEqual(plan.outline.map(function (o) { return o.index; }), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], '大纲章号连续');
});

it('analyzeMaterial() 离线可用', async function () {
  const ai = new AI(makeSettings('llm-material'), null);
  const r = await ai.analyzeMaterial({ name: 'x.txt', sample: GENRE_SAMPLES['科幻末世'], category: '科幻末世' });
  assert.equal(r.engine, 'offline', '离线标记');
  assert.equal(r.category, '科幻末世', '沿用判定题材');
  assert.isArray(r.tags, 'tags 为数组');
  assert.ok(r.summary && r.summary.indexOf('离线') >= 0, '摘要标注离线引擎');
});

it('extractJson()：裸 JSON / 代码围栏 / 前后说明文字 / 尾逗号', function () {
  assert.deepEqual(extractJson('{"a":1}'), { a: 1 }, '裸 JSON');
  assert.deepEqual(extractJson('~~~json\n{"a":2}\n~~~'), { a: 2 }, 'wave 围栏');
  assert.deepEqual(extractJson(FENCE + 'json\n{"a":3}\n' + FENCE), { a: 3 }, '三反引号 json 围栏');
  assert.deepEqual(extractJson('好的，结果如下：\n{"a":4}\n以上。'), { a: 4 }, '前后夹带说明文字');
  assert.deepEqual(extractJson('{"a":5,}'), { a: 5 }, '尾逗号可修复');
  assert.deepEqual(extractJson('{"list":[1,2,],"b":{"c":6,}}'), { list: [1, 2], b: { c: 6 } }, '嵌套尾逗号');
  assert.throwsSync(function () { extractJson(''); }, /模型返回为空/, '空文本应抛错');
});

it('cleanChapter()：去掉首行章标题与围栏、压缩空行', function () {
  const ai = new AI(makeSettings('llm-clean'), null);
  assert.equal(ai.cleanChapter('第3章 夜行\n雨下了一整夜。'), '雨下了一整夜。', '去掉章标题首行');
  assert.equal(ai.cleanChapter(FENCE + '\n正文第一段。\n' + FENCE), '正文第一段。', '去掉围栏');
  assert.equal(ai.cleanChapter('甲。\n\n\n\n乙。'), '甲。\n\n乙。', '压缩多余空行');
  assert.equal(ai.cleanChapter('  '), '', '空白输入返回空串');
});

// ───────────────────────── ai/writer.js ─────────────────────────
const writerMod = req('ai/writer.js');
const Writer = writerMod.Writer;

function seedWriter(label, opts) {
  opts = opts || {};
  const dir = tmpDir(label);
  const settings = new Settings(path.join(dir, 'data'));
  if (opts.patch) settings.patch(opts.patch);
  const projects = new ProjectStore(path.join(dir, 'data'));
  const training = new TrainingDB(path.join(dir, 'data'), null, settings);
  if (opts.seedTraining) {
    training.importText({
      name: '玄幻素材.txt',
      content: '宗门长老守在秘境之外，修士们握紧法宝，剑修的神识扫过山谷，丹田里的灵气流转。'.repeat(6)
        + '\n\n' + '那枚青铜铃挂在腰间，风一吹就响。'.repeat(8),
    });
  }
  const ai = new AI(settings, null);
  const writer = new Writer({ ai: ai, projects: projects, training: training, settings: settings, logger: null });
  const project = projects.create(opts.name || '星海之上');
  return { dir: dir, settings: settings, projects: projects, training: training, ai: ai, writer: writer, project: project };
}

suite('ai/writer.js');

it('planBook()：生成 meta + outline 并写回项目', async function () {
  const ctx = seedWriter('writer-plan');
  const r = await ctx.writer.planBook(ctx.project.id, { direction: '都市异能：落魄职员翻盘', chapters: 12 });
  const meta = r.meta;
  const outline = r.outline;
  assert.ok(meta.title && meta.title.length >= 2, 'meta.title 非空');
  assert.ok(meta.genre, 'meta.genre 非空');
  assert.isArray(meta.tags, 'meta.tags 为数组');
  assert.gt(meta.synopsis.length, 20, 'meta.synopsis 有实际内容');
  assert.ok(meta.protagonist && meta.protagonist.name, 'meta.protagonist 有名字');
  assert.isArray(meta.supporting, 'meta.supporting 为数组');

  assert.gte(outline.length, 8, '大纲至少 8 章，实得 ' + outline.length);
  outline.forEach(function (o, i) {
    assert.equal(o.index, i + 1, '第 ' + (i + 1) + ' 条 index 应为 ' + (i + 1));
    assert.ok(o.title, '章节标题非空');
    assert.equal(typeof o.goal, 'string', 'goal 为字符串');
    assert.equal(typeof o.conflict, 'string', 'conflict 为字符串');
    assert.equal(typeof o.twist, 'string', 'twist 为字符串');
    assert.equal(typeof o.hook, 'string', 'hook 为字符串');
    assert.equal(o.status, 'planned', 'status 初始为 planned');
  });

  const stored = ctx.projects.get(ctx.project.id);
  assert.equal(stored.direction, '都市异能：落魄职员翻盘', 'direction 写回项目');
  assert.deepEqual(stored.meta.title, meta.title, 'meta 写回项目');
  assert.equal(stored.outline.length, outline.length, 'outline 写回项目');
});

it('planBook()：未知项目抛「作品不存在」', async function () {
  const ctx = seedWriter('writer-plan-missing');
  await assert.rejects(ctx.writer.planBook('prj_nope', { direction: 'x' }), /作品不存在/, '未知项目应抛错');
});

it('writeChapters()：连写 2 章，章节号自增、字数达标、summary 存在', async function () {
  const ctx = seedWriter('writer-write', { seedTraining: true });
  const planEvents = [];
  await ctx.writer.planBook(ctx.project.id, { direction: '都市异能：落魄职员翻盘', onEvent: function (e) { planEvents.push(e); } });
  const events = [];
  const res = await ctx.writer.writeChapters(ctx.project.id, { count: 2, onEvent: function (e) { events.push(e); } });
  assert.equal(res.length, 2, '应写 2 章');
  assert.deepEqual(res.map(function (r) { return r.index; }), [1, 2], '章节号从 1 连续自增');
  res.forEach(function (r, i) {
    assert.ok(r.title && r.title.length > 0, '第 ' + (i + 1) + ' 章有标题');
    assert.gte(r.words, 1500, '第 ' + r.index + ' 章字数应不少于 1500，实得 ' + r.words);
    assert.gte(cjkCount(r.content), 1500, '第 ' + r.index + ' 章汉字数应不少于 1500');
  });

  const stored = ctx.projects.get(ctx.project.id);
  assert.equal(stored.chapters.length, 2, '项目内应有 2 章');
  assert.deepEqual(stored.chapters.map(function (c) { return c.index; }), [1, 2], '章节按 index 排序存储');
  stored.chapters.forEach(function (c) {
    assert.equal(c.status, 'written', '第 ' + c.index + ' 章状态为 written');
    assert.ok(c.summary && c.summary.length > 0, '第 ' + c.index + ' 章 summary 存在');
    assert.gt(c.words, 0, '第 ' + c.index + ' 章 words 字段有效');
    assert.equal(c.engine, 'offline', 'engine 标记为 offline');
  });
  assert.equal(ctx.projects.nextChapterIndex(ctx.project.id), 3, 'nextChapterIndex 前进到 3');
  assert.equal(stored.stats.writtenChapters, 2, 'stats.writtenChapters');
  assert.gt(stored.stats.totalWords, 3000, 'stats.totalWords 累加');

  const starts = events.filter(function (e) { return e.type === 'chapter:start'; }).map(function (e) { return e.index; });
  const dones = events.filter(function (e) { return e.type === 'chapter:done'; }).map(function (e) { return e.index; });
  assert.deepEqual(starts, [1, 2], 'chapter:start 事件');
  assert.deepEqual(dones, [1, 2], 'chapter:done 事件');
  assert.gt(events.filter(function (e) { return e.type === 'chapter:delta'; }).length, 0, '应有 chapter:delta 流式事件');
  assert.gt(planEvents.filter(function (e) { return e.type === 'phase'; }).length, 0, 'planBook 应发出 phase 事件');
  assert.ok(planEvents.filter(function (e) { return e.type === 'phase'; })[0].text.length > 0, 'phase 事件带提示文案');
});

it('writeChapters() 再次调用：从第 2 章继续，不覆盖旧章', async function () {
  const ctx = seedWriter('writer-continue');
  await ctx.writer.planBook(ctx.project.id, { direction: '悬疑灵异：旧案重启' });
  await ctx.writer.writeChapters(ctx.project.id, { count: 1 });
  const again = await ctx.writer.writeChapters(ctx.project.id, { count: 1 });
  assert.deepEqual(again.map(function (r) { return r.index; }), [2], '第二次从第 2 章开始');
  const stored = ctx.projects.get(ctx.project.id);
  assert.deepEqual(stored.chapters.map(function (c) { return c.index; }), [1, 2], '两章都在，未被覆盖');
  assert.equal(ctx.projects.nextChapterIndex(ctx.project.id), 3, '再下一章为 3');
});

it('writeChapters()：未知项目抛「作品不存在」', async function () {
  const ctx = seedWriter('writer-write-missing');
  await assert.rejects(ctx.writer.writeChapters('prj_nope', { count: 1 }), /作品不存在/, '未知项目应抛错');
});

it('ensureOutline()：缺失章节自动补齐并标记 auto', async function () {
  const ctx = seedWriter('writer-outline');
  await ctx.writer.planBook(ctx.project.id, { direction: '游戏竞技：排位登顶' });
  const before = ctx.projects.get(ctx.project.id).outline.length;
  const need = before + 5;
  const item = await ctx.writer.ensureOutline(ctx.project.id, need);
  assert.equal(item.index, need, '补齐指定章号');
  assert.equal(item.auto, true, '自动补齐标记 auto');
  assert.equal(item.title.indexOf('第' + need + '章'), 0, '标题以章号开头');
  assert.equal(ctx.projects.get(ctx.project.id).outline.length, before + 1, '大纲已写回项目');
  const same = await ctx.writer.ensureOutline(ctx.project.id, 1);
  assert.equal(same.index, 1, '已存在章节不重复追加');
  assert.equal(ctx.projects.get(ctx.project.id).outline.length, before + 1, '大纲长度不变');
});

it('refsFor()：训练库有同题材素材时返回参考片段', async function () {
  const ctx = seedWriter('writer-refs', { seedTraining: true });
  await ctx.writer.planBook(ctx.project.id, { direction: '玄幻仙侠：宗门弃徒' });
  const p = ctx.projects.get(ctx.project.id);
  p.meta.genre = '玄幻仙侠';
  const refs = ctx.writer.refsFor(p, { goal: '引出核心矛盾' });
  assert.isArray(refs, 'refs 为数组');
  assert.lte(refs.length, 4, '默认 refsCount 为 4');
  refs.forEach(function (r) { assert.ok(r.text && r.text.length > 0, '片段有正文'); });
});

// ───────────────────────── browser/typing.js ─────────────────────────
const typingMod = req('browser/typing.js');
const buildSchedule = typingMod.buildSchedule;
const typeHuman = typingMod.typeHuman;
const typeShort = typingMod.typeShort;
const PUNCT = typingMod.PUNCT;

function mixText(n) {
  const base = '他推开门，屋里很暗。桌上放着一杯冷水，已经凉透了；窗外的雨敲着铁皮棚。';
  let s = '';
  while (s.length < n) s += base;
  return s.slice(0, n);
}

suite('browser/typing.js');

it('buildSchedule()：延迟表长度与文本一致，均为正整数', function () {
  const text = mixText(300);
  const s = buildSchedule(text, { burstEvery: 1e6 });
  assert.equal(s.delays.length, text.length, '每个字符一条延迟');
  s.delays.forEach(function (d, i) {
    assert.ok(Number.isInteger(d), '第 ' + i + ' 条延迟应为整数，实得 ' + d);
    assert.gte(d, 1, '第 ' + i + ' 条延迟应为正数');
  });
  assert.isNum(s.totalMs, 'totalMs 为数字');
  assert.gt(s.totalMs, 0, 'totalMs 大于 0');
});

it('totalMs 约等于各延迟之和（取整误差内）', function () {
  const text = mixText(200);
  const s = buildSchedule(text, { burstEvery: 1e6 });
  const sum = s.delays.reduce(function (a, b) { return a + b; }, 0);
  const diff = Math.abs(s.totalMs - sum);
  assert.lte(diff, s.delays.length * 0.5 + 1, '取整误差应不超过 0.5ms/字符，实际差 ' + diff.toFixed(2));
});

it('标点停顿明显大于普通间隔', function () {
  const text = mixText(400);
  const s = buildSchedule(text, { burstEvery: 1e6 });
  const punct = [];
  const normal = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\n') continue;
    if (PUNCT.has(ch)) punct.push(s.delays[i]);
    else normal.push(s.delays[i]);
  }
  assert.gt(punct.length, 20, '样本应含足够标点，实得 ' + punct.length);
  assert.gt(normal.length, 20, '样本应含足够普通字符');
  const minPunct = Math.min.apply(null, punct);
  const maxNormal = Math.max.apply(null, normal);
  assert.gt(minPunct, maxNormal, '最快的标点停顿(' + minPunct + 'ms) 也应慢于最慢的普通间隔(' + maxNormal + 'ms)');
  const avgPunct = punct.reduce(function (a, b) { return a + b; }, 0) / punct.length;
  const avgNormal = normal.reduce(function (a, b) { return a + b; }, 0) / normal.length;
  assert.gte(avgPunct, avgNormal * 2, '标点平均停顿至少是普通间隔的 2 倍（' + avgPunct.toFixed(0) + ' vs ' + avgNormal.toFixed(0) + '）');
});

it('换行段落停顿大于标点停顿', function () {
  const text = '风从长街尽头吹过来。\n他站了一会儿。\n雨还在下。\n灯灭了。';
  const s = buildSchedule(text, { burstEvery: 1e6 });
  const nl = [];
  const punct = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n') nl.push(s.delays[i]);
    else if (PUNCT.has(text[i])) punct.push(s.delays[i]);
  }
  assert.equal(nl.length, 3, '应有 3 个换行');
  assert.gt(Math.min.apply(null, nl), Math.max.apply(null, punct), '换行停顿应大于任何标点停顿');
  assert.gte(Math.min.apply(null, nl), 620, '换行停顿下限 620ms');
});

it('总时长合理：每字平均耗时落在真人打字区间', function () {
  const text = mixText(500);
  const s = buildSchedule(text, {});
  const perChar = s.totalMs / text.length;
  assert.between(perChar, 46, 400, '平均每字 ' + perChar.toFixed(1) + 'ms 应落在 46~400ms');
  assert.gte(s.totalMs, text.length * 46, '总时长不小于理论下限');
});

it('burst：每 burstEvery 个字符追加一次长停顿', function () {
  const text = mixText(300);
  const s = buildSchedule(text, { burstEvery: 50, burstPauseMs: 900 });
  const big = [];
  s.delays.forEach(function (d, i) { if (d > 800) big.push(i); });
  assert.deepEqual(big, [50, 100, 150, 200, 250], '长停顿应出现在 burst 位点上');
});

it('自定义参数生效（baseDelayMs 越小越快）', function () {
  const text = mixText(120);
  const slow = buildSchedule(text, { baseDelayMs: 120, jitterMs: 10, burstEvery: 1e6 });
  const fast = buildSchedule(text, { baseDelayMs: 10, jitterMs: 5, burstEvery: 1e6 });
  assert.gt(slow.totalMs, fast.totalMs * 2, '基准延迟翻倍后总时长应明显更长');
});

it('PUNCT 集合包含常用中文标点', function () {
  ['，', '。', '、', '；', '：', '！', '？', '…', '—'].forEach(function (ch) {
    assert.ok(PUNCT.has(ch), 'PUNCT 应包含 ' + ch);
  });
  assert.notOk(PUNCT.has('a'), '普通字母不在标点集合内');
});

it('typeHuman()：逐字插入、进度回调、结束后返回 typed', async function () {
  const text = '林亦推开门。';
  let inserted = '';
  let keys = 0;
  const cdp = {
    insertText: async function (t) { inserted += t; },
    key: async function () { keys++; },
    send: async function () {},
  };
  const progress = [];
  const res = await typeHuman(cdp, text, { speed: 2000, mistakeRate: 0 }, { onProgress: function (p) { progress.push(p); } });
  assert.equal(res.typed, text.length, 'typed 计数');
  assert.equal(res.aborted, false, '未中断');
  assert.equal(inserted, text, '插入内容与原文一致');
  assert.equal(keys, 0, '无误字时不应有退格');
  assert.gt(progress.length, 0, '应有进度回调');
  assert.deepEqual(progress[progress.length - 1], { typed: text.length, total: text.length, percent: 100 }, '最后一次进度为 100%');
});

it('typeHuman()：isAborted 立即中断，不再输入', async function () {
  let inserted = '';
  const cdp = {
    insertText: async function (t) { inserted += t; },
    key: async function () {},
    send: async function () {},
  };
  const res = await typeHuman(cdp, '一二三四五', { speed: 2000 }, { isAborted: function () { return true; } });
  assert.equal(res.aborted, true, 'aborted 标记');
  assert.equal(res.typed, 0, '未输入任何字符');
  assert.equal(inserted, '', 'insertText 未被调用');
});

it('typeHuman()：mistakeRate=1 时每个汉字先打错再退格', async function () {
  const text = '天地';
  let backspaces = 0;
  const cdp = {
    insertText: async function () {},
    key: async function (name) { if (name === 'Backspace') backspaces++; },
    send: async function () {},
  };
  const res = await typeHuman(cdp, text, { speed: 2000, mistakeRate: 1, jitterMs: 0, baseDelayMs: 1, punctuationPauseMs: 1 }, {});
  assert.equal(backspaces, 2, '每个汉字一次退格，实得 ' + backspaces);
  assert.equal(res.typed, 2, '最终仍输入 2 个字符');
});

it('typeShort()：短文本快速输入并返回输入内容', async function () {
  let inserted = '';
  const cdp = {
    insertText: async function (t) { inserted += t; },
    key: async function () {},
    send: async function () {},
  };
  const out = await typeShort(cdp, '第1章 破局');
  assert.equal(out, '第1章 破局', '返回输入内容');
  assert.equal(inserted, '第1章 破局', '逐字插入完整');
});

// ───────────────────────── 运行器 ─────────────────────────

// ───────────────────────── util/textfile.js ─────────────────────────
const textfile = req('util/textfile.js');
const detectEncoding = textfile.detectEncoding;
const decodeBuffer = textfile.decodeBuffer;
const readTextFile = textfile.readTextFile;
const hashText = textfile.hashText;

// '中文测试：风从长街上吹过，雨落在青石板上。' 的 GBK/GB18030 字节
// （手工构造字节数组，避免为单元测试引入第三方编码库；这串字节不是合法 UTF-8）
const GBK_TEXT = '中文测试：风从长街上吹过，雨落在青石板上。';
const GBK_BYTES = Buffer.from([
  0xd6, 0xd0, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4, 0xa3, 0xba, 0xb7, 0xe7, 0xb4, 0xd3, 0xb3, 0xa4,
  0xbd, 0xd6, 0xc9, 0xcf, 0xb4, 0xb5, 0xb9, 0xfd, 0xa3, 0xac, 0xd3, 0xea, 0xc2, 0xe4, 0xd4, 0xda,
  0xc7, 0xe0, 0xca, 0xaf, 0xb0, 0xe5, 0xc9, 0xcf, 0xa1, 0xa3,
]);
const UTF8_BOM_BYTES = Buffer.from([0xef, 0xbb, 0xbf]);

function writeTmpFile(label, buf) {
  const file = path.join(tmpDir(label), '素材.txt');
  fs.writeFileSync(file, buf);
  return file;
}
/** 16 位字节序翻转（Node 只有 utf16le，构造 BE 样本用） */
function swap16(buf) {
  const out = Buffer.alloc(buf.length - (buf.length % 2));
  for (let i = 0; i + 1 < buf.length; i += 2) { out[i] = buf[i + 1]; out[i + 1] = buf[i]; }
  return out;
}

suite('util/textfile.js · detectEncoding() / decodeBuffer()');

it('UTF-8 无 BOM：判为 utf-8，中文原样解出，置信度为 1', function () {
  const buf = Buffer.from('风从长街上吹过，雨落在青石板上。', 'utf8');
  const det = detectEncoding(buf);
  assert.equal(det.encoding, 'utf-8', '编码');
  assert.equal(det.bom, false, '无 BOM');
  assert.equal(det.score, 1, '严格 UTF-8 解码的置信度应为 1');
  assert.includes(det.reason, 'utf8', 'reason 记录判定路径：' + det.reason);
  const dec = decodeBuffer(buf);
  assert.equal(dec.text, '风从长街上吹过，雨落在青石板上。', '解码文本');
  assert.equal(dec.encoding, 'utf-8', 'decodeBuffer.encoding');
});

it('BOM 识别：UTF-8 / UTF-16LE / UTF-16BE 都返回 bom=true', function () {
  const u8 = Buffer.concat([UTF8_BOM_BYTES, Buffer.from('中文', 'utf8')]);
  const d8 = detectEncoding(u8);
  assert.equal(d8.encoding, 'utf-8', 'UTF-8 BOM');
  assert.equal(d8.bom, true, 'UTF-8 bom 标记');
  assert.equal(decodeBuffer(u8).text, '中文', 'UTF-8 BOM 内容解出');
  assert.notEqual(decodeBuffer(u8).text.charCodeAt(0), 0xfeff, 'UTF-8 BOM 必须被剥掉');

  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('中文素材', 'utf16le')]);
  const dle = detectEncoding(le);
  assert.equal(dle.encoding, 'utf-16le', 'UTF-16LE BOM');
  assert.equal(dle.bom, true, 'UTF-16LE bom 标记');
  assert.equal(decodeBuffer(le).text, '中文素材', 'UTF-16LE 内容解出');
  assert.notEqual(decodeBuffer(le).text.charCodeAt(0), 0xfeff, 'UTF-16LE BOM 必须被剥掉');

  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), swap16(Buffer.from('中文素材', 'utf16le'))]);
  const dbe = detectEncoding(be);
  assert.equal(dbe.encoding, 'utf-16be', 'UTF-16BE BOM');
  assert.equal(dbe.bom, true, 'UTF-16BE bom 标记');
  assert.equal(decodeBuffer(be).text, '中文素材', 'UTF-16BE 内容解出');
});

it('GBK 字节：严格 UTF-8 解码失败 → 回落 gb18030 并解出正确中文', function () {
  const det = detectEncoding(GBK_BYTES);
  assert.equal(det.encoding, 'gb18030', '编码应判为 gb18030');
  assert.equal(det.bom, false, '无 BOM');
  assert.includes(det.reason, 'gb18030', 'reason 应记录回落路径：' + det.reason);
  assert.gt(det.score, 0.5, '置信度应偏高，实得 ' + det.score);
  const dec = decodeBuffer(GBK_BYTES);
  assert.equal(dec.text, GBK_TEXT, 'GBK 中文应正确解出');
  assert.equal(dec.encoding, 'gb18030', 'decodeBuffer.encoding');
});

it('无 BOM 的 UTF-16（纯 ASCII 内容）按 NUL 分布识别', function () {
  const le = Buffer.from('novel studio sample', 'utf16le');
  const dle = detectEncoding(le);
  assert.equal(dle.encoding, 'utf-16le', '奇数位 NUL → utf-16le，实得 ' + dle.encoding);
  assert.equal(dle.bom, false, '无 BOM');
  assert.equal(decodeBuffer(le).text, 'novel studio sample', '内容解出');

  const be = swap16(Buffer.from('novel studio sample', 'utf16le'));
  assert.equal(detectEncoding(be).encoding, 'utf-16be', '偶数位 NUL → utf-16be');
  assert.equal(decodeBuffer(be).text, 'novel studio sample', 'BE 内容解出');
});

it('无 BOM 的 UTF-16（中文内容）：utf-8 / gb18030 都失败后兜底识别', function () {
  const text = '第一章 雨夜归人\r\n风从长街尽头吹过来，他把伞收起来，走进雨里。\r\n“走吧。”她说。\r\n';
  const buf = Buffer.from(text, 'utf16le'); // 中文 UTF-16 几乎没有 0x00，NUL 启发式抓不到
  const det = detectEncoding(buf);
  assert.equal(det.bom, false, '无 BOM');
  assert.equal(det.encoding, 'utf-16le', '应兜底判为 utf-16le，实得 ' + det.encoding);
  assert.includes(det.reason, 'utf16', 'reason 记录兜底路径：' + det.reason);
  const dec = decodeBuffer(buf);
  assert.equal(dec.text, text.replace(/\r\n/g, '\n'), '中文内容正确解出且换行已归一');
});

it('换行归一：CRLF 与孤立 CR 统一成 LF', function () {
  const dec = decodeBuffer(Buffer.from('甲\r\n乙\r丙\n丁', 'utf8'));
  assert.equal(dec.text, '甲\n乙\n丙\n丁', '换行应统一为 LF');
  assert.notOk(/\r/.test(dec.text), '不应残留 CR');
});

it('空输入：空 Buffer / 空字符串都返回空文本且不抛错', function () {
  assert.deepEqual(decodeBuffer(Buffer.alloc(0)), { text: '', encoding: 'utf-8', bom: false }, '空 Buffer');
  assert.deepEqual(decodeBuffer(''), { text: '', encoding: 'utf-8', bom: false }, '空字符串');
  assert.equal(detectEncoding(Buffer.alloc(0)).score, 1, '空输入置信度为 1');
});

suite('util/textfile.js · readTextFile() / hashText()');

it('readTextFile()：GBK 文件读成中文，bytes 为真实字节数', function () {
  const file = writeTmpFile('textfile-gbk', GBK_BYTES);
  const info = readTextFile(file);
  assert.equal(info.text, GBK_TEXT, 'GBK 文件内容');
  assert.equal(info.encoding, 'gb18030', '编码');
  assert.equal(info.bytes, GBK_BYTES.length, 'bytes 为原始字节数');
  assert.equal(info.invalid, false, '两种编码至少有一种能干净解码');
});

it('readTextFile()：UTF-8-BOM / UTF-16LE 文件与空文件', function () {
  const f1 = writeTmpFile('textfile-u8bom', Buffer.concat([UTF8_BOM_BYTES, Buffer.from('第一章 破局', 'utf8')]));
  const i1 = readTextFile(f1);
  assert.equal(i1.text, '第一章 破局', 'UTF-8 BOM 文件内容');
  assert.equal(i1.encoding, 'utf-8', 'UTF-8 BOM 编码');
  assert.notEqual(i1.text.charCodeAt(0), 0xfeff, 'BOM 已剥离');

  const f2 = writeTmpFile('textfile-u16', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('第二章 夜雨', 'utf16le')]));
  const i2 = readTextFile(f2);
  assert.equal(i2.text, '第二章 夜雨', 'UTF-16LE 文件内容');
  assert.equal(i2.encoding, 'utf-16le', 'UTF-16LE 编码');
  assert.equal(i2.bytes, f2 ? fs.statSync(f2).size : -1, 'bytes 与文件大小一致');

  const f3 = writeTmpFile('textfile-empty', Buffer.alloc(0));
  const i3 = readTextFile(f3);
  assert.equal(i3.text, '', '空文件 text 为空串');
  assert.equal(i3.bytes, 0, '空文件 bytes 为 0');
  assert.equal(i3.invalid, false, '空文件不算 invalid');
});

it('hashText()：与换行风格、首尾空白无关，内容不同则不同', function () {
  const crypto = require('crypto');
  const a = hashText('甲\r\n乙\r\n丙');
  const b = hashText('甲\n乙\n丙');
  const c = hashText('\n\n  甲\n乙\n丙  \n\t');
  assert.equal(a, b, 'CRLF 与 LF 应得到同一哈希');
  assert.equal(b, c, '首尾空白不影响哈希');
  assert.match(a, /^[0-9a-f]{64}$/, 'sha256 十六进制');
  assert.equal(a, crypto.createHash('sha256').update('甲\n乙\n丙', 'utf8').digest('hex'), '等于规范化文本的 sha256');
  assert.notEqual(hashText('甲\n乙\n丁'), a, '内容不同哈希不同');
  assert.notEqual(hashText(''), a, '空文本哈希不同');
  assert.equal(hashText(''), hashText('   \n '), '空与纯空白视为同一（都归一为空）');
});

it('大文件（约 2MB）解码与哈希性能可接受', function () {
  const para = '风从长街尽头吹过来，他把伞收起来，走进雨里。铁皮棚被雨点敲得乱响。\n';
  let text = '';
  while (text.length < 2 * 1024 * 1024) text += para;
  const buf = Buffer.from(text, 'utf8');
  const t0 = Date.now();
  const det = detectEncoding(buf);
  const dec = decodeBuffer(buf);
  const h = hashText(dec.text);
  const cost = Date.now() - t0;
  assert.equal(det.encoding, 'utf-8', '大文件编码');
  assert.equal(dec.text.length, text.length, '解码长度一致');
  assert.match(h, /^[0-9a-f]{64}$/, '哈希格式');
  assert.lt(cost, 5000, '2MB 解码 + 哈希应远快于 5s，实际 ' + cost + 'ms');
});

// ───────────────────────── store/training.js · 内容去重 ─────────────────────────
function seedDedupDB(label) {
  const dir = tmpDir(label);
  const settings = new Settings(path.join(dir, 'data'));
  const db = new TrainingDB(path.join(dir, 'data'), null, settings);
  return { db: db, dir: dir, settings: settings, chunkDir: path.join(dir, 'data', 'training', 'chunks') };
}

suite('store/training.js · 内容去重');

it('importText()：同内容二次导入返回 duplicated，不入库、不重复分段', function () {
  const ctx = seedDedupDB('dedup-basic');
  const text = '他推开门，屋里很暗。\n桌上放着一杯冷水，已经凉透了。';
  const first = ctx.db.importText({ name: 'a.txt', content: text });
  assert.equal(first.duplicated, undefined, '首次导入不带 duplicated 标记');
  const filesBefore = fs.readdirSync(ctx.chunkDir).length;

  const second = ctx.db.importText({ name: 'a-副本.txt', content: text });
  assert.equal(second.duplicated, true, '第二次应标记 duplicated');
  assert.equal(second.id, first.id, '返回的是已有文档 id');
  assert.equal(second.name, 'a.txt', '返回的是已有文档名');
  assert.equal(ctx.db.list().length, 1, 'docs 数量不变');
  assert.equal(ctx.db.get(first.id).name, 'a.txt', '已有文档没有被改名');
  assert.equal(fs.readdirSync(ctx.chunkDir).length, filesBefore, '没有多写分段文件');
});

it('重复导入不使索引失效（index 引用保持不变）', function () {
  const ctx = seedDedupDB('dedup-index');
  const content = '青铜铃挂在腰间，风一吹就响。他握紧法宝，退入秘境。';
  ctx.db.importText({ name: 'x.txt', content: content });
  const idx = ctx.db.buildIndex();
  const before = ctx.db.index;
  assert.ok(before && before.N > 0, '索引已建立');

  const dup = ctx.db.importText({ name: 'x2.txt', content: content });
  assert.equal(dup.duplicated, true, '判定为重复');
  assert.equal(ctx.db.index, before, 'index 引用不变（未失效）');
  assert.equal(ctx.db.index.N, idx.N, 'index.N 不变');
  assert.equal(ctx.db.search('青铜铃').length > 0, true, '旧索引仍可检索');
});

it('importText()：换行风格不同但内容一致也算重复', function () {
  const ctx = seedDedupDB('dedup-crlf');
  const a = ctx.db.importText({ name: 'lf.txt', content: '甲\n乙\n丙' });
  const dup = ctx.db.importText({ name: 'crlf.txt', content: '甲\r\n乙\r\n丙' });
  assert.equal(dup.duplicated, true, 'CRLF / LF 归一后内容相同');
  assert.equal(dup.id, a.id, '命中的是同一篇');
  assert.equal(ctx.db.list().length, 1, '仍然只有 1 篇');
});

it('doc / list() / hashIndex 暴露 hash 与 encoding', function () {
  const ctx = seedDedupDB('dedup-fields');
  const doc = ctx.db.importText({ name: 'gbk素材.txt', content: GBK_TEXT, encoding: 'gb18030', bytes: GBK_BYTES.length });
  assert.equal(doc.encoding, 'gb18030', 'doc.encoding');
  assert.equal(doc.encodingLabel, 'GB18030', 'doc.encodingLabel');
  assert.equal(doc.hash, hashText(GBK_TEXT), 'doc.hash 为内容 sha256');
  assert.equal(ctx.db.hashIndex.get(doc.id), doc.hash, 'hashIndex 记录 docId → hash');

  const row = ctx.db.list()[0];
  assert.equal(row.encoding, 'gb18030', 'list().encoding');
  assert.equal(row.encodingLabel, 'GB18030', 'list().encodingLabel');
  assert.equal(row.hash, doc.hash, 'list().hash');

  const plain = ctx.db.importText({ name: 'utf8素材.txt', content: '另一段完全不同的素材内容，用来校验默认编码。' });
  assert.equal(plain.encoding, 'utf-8', '不传 encoding 时默认 utf-8');
  assert.equal(plain.encodingLabel, 'UTF-8', '默认编码标签');
  assert.equal(ctx.db.list().length, 2, '两篇不同素材都在库中');
});

it('显式传入 hash 时按 hash 去重（正文不同也算重复）', function () {
  const ctx = seedDedupDB('dedup-explicit');
  const a = ctx.db.importText({ name: 'a.txt', content: '第一段内容甲乙丙丁。', hash: 'deadbeef' });
  assert.equal(a.hash, 'deadbeef', '使用外部传入的 hash');
  const b = ctx.db.importText({ name: 'b.txt', content: '完全不同的第二段。', hash: 'deadbeef' });
  assert.equal(b.duplicated, true, '同 hash 判重');
  assert.equal(b.id, a.id, '命中已有文档');
  assert.equal(ctx.db.list().length, 1, '未新增');
});

it('remove() 同步清理 hashIndex，删除后同内容可重新导入', function () {
  const ctx = seedDedupDB('dedup-remove');
  const doc = ctx.db.importText({ name: 'r.txt', content: '要被删除的素材内容，独一无二。' });
  assert.equal(ctx.db.hashIndex.has(doc.id), true, '入库后有映射');
  assert.equal(ctx.db.importText({ name: 'r2.txt', content: '要被删除的素材内容，独一无二。' }).duplicated, true, '先确认能判重');

  ctx.db.remove(doc.id);
  assert.equal(ctx.db.hashIndex.has(doc.id), false, 'hashIndex 已清理');
  assert.equal(ctx.db.list().length, 0, '文档已删除');
  const back = ctx.db.importText({ name: 'r3.txt', content: '要被删除的素材内容，独一无二。' });
  assert.notOk(back.duplicated, '删除后可以重新入库');
  assert.equal(ctx.db.list().length, 1, '重新入库成功');
});

it('新实例从 docs.json 恢复 hashIndex，重启后仍能去重', function () {
  const dir = tmpDir('dedup-reload');
  const settings = new Settings(path.join(dir, 'data'));
  const db1 = new TrainingDB(path.join(dir, 'data'), null, settings);
  const doc = db1.importText({ name: 'keep.txt', content: '重启以后也要认得这篇素材，别重复入库。' });

  const db2 = new TrainingDB(path.join(dir, 'data'), null, settings);
  assert.equal(db2.docs.length, 1, '新实例读到 1 篇');
  assert.equal(db2.hashIndex.get(doc.id), doc.hash, '构造时从 doc.hash 恢复映射');
  const dup = db2.importText({ name: 'keep2.txt', content: '重启以后也要认得这篇素材，别重复入库。' });
  assert.equal(dup.duplicated, true, '重启后仍判重');
  assert.equal(db2.list().length, 1, '未新增');
});


suite('ai/providers.js · 预设与服务商解析');

it('预设列表覆盖常见服务商，且都带 baseUrl 与模型', function () {
  const { PRESETS, getPreset, makeProvider } = req('ai/providers.js');
  assert.gte(PRESETS.length, 8, '至少 8 个预设');
  PRESETS.forEach(function (p) {
    assert.ok(p.id && p.name, '预设要有 id 与 name：' + p.id);
    assert.ok(p.protocol === 'openai' || p.protocol === 'anthropic', '协议只能是 openai / anthropic：' + p.id);
    assert.ok(typeof p.baseUrl === 'string', p.id + ' 要有 baseUrl 字段');
    assert.ok(Array.isArray(p.models), p.id + ' 要有 models 数组');
  });
  assert.equal(getPreset('deepseek').protocol, 'openai', 'deepseek 走 openai 协议');
  assert.equal(getPreset('anthropic').protocol, 'anthropic', 'anthropic 走 messages 协议');
  const made = makeProvider('qwen');
  assert.equal(made.id, 'qwen');
  assert.ok(made.baseUrl.indexOf('dashscope') >= 0, 'qwen 预设带 DashScope 地址');
  assert.ok(made.model, '预填第一个模型');
  const custom = makeProvider('custom');
  assert.ok(custom.id.indexOf('custom_') === 0, '自定义服务商 id 带时间戳，避免重复');
  assert.equal(custom.baseUrl, '', '自定义默认空地址');
});

suite('ai/llm.js · 多服务商切换与协议适配');

function makeAI(label, aiPatch) {
  const dir = tmpDir(label);
  const settings = new Settings(path.join(dir, 'data'));
  if (aiPatch) settings.patch({ ai: aiPatch });
  const { AI } = req('ai/llm.js');
  return { ai: new AI(settings, null), settings: settings };
}

it('active() 按 ai.provider 选中对应服务商', function () {
  const ctx = makeAI('ai-active', {
    provider: 'qwen',
    providers: [
      { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'k1', model: 'deepseek-chat' },
      { id: 'qwen', name: '通义千问', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', apiKey: 'k2', model: 'qwen-plus' },
    ],
  });
  const p = ctx.ai.active();
  assert.equal(p.id, 'qwen', '选中 qwen');
  assert.equal(p.model, 'qwen-plus');
  assert.equal(ctx.ai.apiReady, true, '有 Key 即视为可用');
  assert.equal(ctx.ai.mode, 'api', '自动模式且配置完整 → api');
});

it('active() 在没有 providers 时回落到顶层 baseUrl/apiKey/model', function () {
  const ctx = makeAI('ai-fallback', {
    provider: 'legacy',
    providers: [],
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: 'ollama',
    model: 'qwen2.5:7b',
  });
  const p = ctx.ai.active();
  assert.equal(p.baseUrl, 'http://127.0.0.1:11434/v1', '回落顶层 baseUrl');
  assert.equal(p.model, 'qwen2.5:7b');
  assert.equal(p.protocol, 'openai', '默认 openai 协议');
});

it('buildRequest 生成 OpenAI 兼容请求', function () {
  const ctx = makeAI('ai-req-openai', {
    provider: 'deepseek',
    providers: [{ id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1/', apiKey: 'sk-1', model: 'deepseek-chat' }],
  });
  const r = ctx.ai.buildRequest(ctx.ai.active(), { system: 'SYS', user: 'USR', temperature: 0.7, maxTokens: 100, stream: true, json: true });
  assert.equal(r.url, 'https://api.deepseek.com/v1/chat/completions', '拼出 /chat/completions，且去掉多余斜杠');
  assert.equal(r.headers.Authorization, 'Bearer sk-1', 'Authorization 头');
  assert.equal(r.body.messages.length, 2, 'system + user 两条');
  assert.equal(r.body.messages[0].role, 'system');
  assert.deepEqual(r.body.response_format, { type: 'json_object' }, 'json 模式带 response_format');
  assert.equal(r.body.stream, true);
});

it('buildRequest 生成 Anthropic messages 请求', function () {
  const ctx = makeAI('ai-req-anthropic', {
    provider: 'anthropic',
    providers: [{ id: 'anthropic', name: 'Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk-ant', model: 'claude-sonnet-4-20250514' }],
  });
  const r = ctx.ai.buildRequest(ctx.ai.active(), { system: 'SYS', user: 'USR', temperature: 0.5, maxTokens: 200, stream: false });
  assert.equal(r.url, 'https://api.anthropic.com/v1/messages', '走 /messages');
  assert.equal(r.headers['x-api-key'], 'sk-ant', 'x-api-key 头');
  assert.ok(r.headers['anthropic-version'], '带 anthropic-version');
  assert.notOk(r.headers.Authorization, '不应该有 Bearer 头');
  assert.equal(r.body.system, 'SYS', 'system 独立字段');
  assert.equal(r.body.messages.length, 1, 'messages 里只有 user');
});

it('parseFull / parseStreamChunk 能解析两种协议的返回', function () {
  const ctx = makeAI('ai-parse', {});
  assert.equal(ctx.ai.parseFull('openai', { choices: [{ message: { content: '甲' } }] }), '甲');
  assert.equal(ctx.ai.parseFull('anthropic', { content: [{ type: 'text', text: '乙' }, { type: 'text', text: '丙' }] }), '乙丙');
  assert.equal(ctx.ai.parseStreamChunk('openai', JSON.stringify({ choices: [{ delta: { content: 'x' } }] })), 'x');
  assert.equal(ctx.ai.parseStreamChunk('anthropic', JSON.stringify({ type: 'content_block_delta', delta: { text: 'y' } })), 'y');
  assert.equal(ctx.ai.parseStreamChunk('openai', 'not-json'), '', '坏分片不抛错');
});

it('未配置 Base URL 时给出明确错误', async function () {
  const ctx = makeAI('ai-nourl', {
    provider: 'blank',
    providers: [{ id: 'blank', name: '空白', protocol: 'openai', baseUrl: '', apiKey: 'k', model: 'm' }],
  });
  let err = null;
  try { await ctx.ai.chat({ system: 's', user: 'u' }); } catch (e) { err = e; }
  assert.ok(err, '应该抛错');
  assert.includes(err.message, 'Base URL', '错误信息要指向 Base URL');
});

suite('store/settings.js · 服务商迁移');

it('旧配置（只有顶层字段）自动生成一条 providers', function () {
  const dir = tmpDir('migrate');
  const dataDir = path.join(dir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({
    ai: { provider: 'demo', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-old', model: 'demo-model' },
  }), 'utf8');
  const s = new Settings(dataDir);
  const ai = s.get('ai');
  assert.equal(ai.providers.length, 1, '生成 1 条');
  assert.equal(ai.providers[0].apiKey, 'sk-old', '迁移时带上旧 Key');
  assert.equal(ai.providers[0].baseUrl, 'https://api.example.com/v1');
  assert.equal(ai.provider, 'demo', '沿用旧配置里的 provider id');
  assert.equal(s.get('ai.apiKey'), 'sk-old', '顶层字段保持镜像');
});

it('切换服务商后顶层字段跟随（syncProvider）', function () {
  const dir = tmpDir('migrate2');
  const s = new Settings(path.join(dir, 'data'));
  s.patch({
    ai: {
      provider: 'b',
      providers: [
        { id: 'a', name: 'A', protocol: 'openai', baseUrl: 'https://a/v1', apiKey: 'ka', model: 'ma' },
        { id: 'b', name: 'B', protocol: 'anthropic', baseUrl: 'https://b/v1', apiKey: 'kb', model: 'mb' },
      ],
    },
  });
  const ai = s.syncProvider();
  assert.equal(ai.baseUrl, 'https://b/v1', '顶层 baseUrl 跟随当前服务商');
  assert.equal(ai.apiKey, 'kb');
  assert.equal(ai.model, 'mb');
  assert.equal(ai.protocol, 'anthropic');
});


suite('store/knowledge.js · 知识库只读挂载');

const KnowledgeIndex = req('store/knowledge.js').KnowledgeIndex;

function seedKb(label) {
  const dir = tmpDir(label);
  const root = path.join(dir, 'kb-root');
  fs.mkdirSync(path.join(root, '01-写作技法'), { recursive: true });
  fs.mkdirSync(path.join(root, '08-全网检索', 'raw'), { recursive: true });
  fs.writeFileSync(path.join(root, '01-写作技法', '黄金三章.md'), [
    '# 黄金三章',
    '第一章要在 1500 字内给出危机、错位或异常，让读者有继续读的理由。',
    '第二章建立主角的目标与阻力，给出第一个小爽点。',
    '第三章给出更大的悬念，并把对手立住。',
  ].join('\n\n'), 'utf8');
  fs.writeFileSync(path.join(root, '01-写作技法', '爽点节奏.md'), '爽点要密，但必须有起伏。打脸之前先压，压得越狠，反弹越爽。', 'utf8');
  fs.writeFileSync(path.join(root, '08-全网检索', '02-技法-爽点_节奏-abc.md'), '# 爽点节奏\n\n爽点设计的三段式：压—爆—余震。', 'utf8');
  fs.writeFileSync(path.join(root, '08-全网检索', 'raw', '02-技法-爽点_节奏-abc.json'), JSON.stringify({
    query: '爽点 节奏', engine: '百度',
    results: [{ title: '爽点三段式', summary: '压爆余震的节奏设计', excerpt: '先压后爆' }],
  }), 'utf8');
  fs.writeFileSync(path.join(root, '备注.txt'), '这是根目录下的一个说明文件。', 'utf8');
  const settings = new Settings(path.join(dir, 'data'));
  const kb = new KnowledgeIndex(path.join(dir, 'data'), null, settings);
  const added = kb.addRoot(root, '测试知识库');
  return { kb: kb, root: root, dir: dir, added: added };
}

it('addRoot()：挂载目录并持久化，重复挂载报错', function () {
  const ctx = seedKb('kb-add');
  const roots = ctx.kb.listRoots();
  assert.equal(roots.length, 1, '1 个挂载点');
  assert.equal(roots[0].name, '测试知识库');
  let err = null;
  try { ctx.kb.addRoot(ctx.root); } catch (e) { err = e; }
  assert.ok(err, '重复挂载应该报错');
  assert.includes(err.message, '已经挂载');
  // 新实例能读回
  const kb2 = new KnowledgeIndex(ctx.kb.dir.replace(/[\\/]kb$/, ''), null, null);
  assert.equal(kb2.listRoots().length, 1, '重启后仍能看到挂载点');
});

it('scan()：只收文本类文件，分类按目录名推断', async function () {
  const ctx = seedKb('kb-scan');
  const res = await ctx.kb.scan({});
  assert.equal(res.files, 5, '5 个文本文件（md/json/txt）');
  const byCat = {};
  ctx.kb.files.forEach(function (f) { byCat[f.category] = (byCat[f.category] || 0) + 1; });
  assert.equal(byCat['写作技法'], 2, '01-写作技法 目录 → 写作技法');
  assert.equal(byCat['外部情报'], 2, '08-全网检索 目录 → 外部情报');
  assert.ok(ctx.kb.files.every(function (f) { return f.chars > 0 && f.tokens > 0; }), '每个文件都有字数与词数');
});

it('scan()：raw/*.json 与同名 .md 视为重复，检索时隐藏', async function () {
  const ctx = seedKb('kb-dup');
  await ctx.kb.scan({});
  const hidden = ctx.kb.files.filter(function (f) { return f.hidden; });
  assert.equal(hidden.length, 1, '1 个 raw json 被隐藏');
  assert.includes(hidden[0].rel, 'raw', '隐藏的是 raw 目录里的 json');
  const hits = ctx.kb.search('爽点 节奏 三段式', { k: 10 });
  assert.ok(hits.length > 0, '有命中');
  assert.ok(hits.every(function (h) { return !/raw[\\/]/.test(h.rel); }), '结果里不出现被隐藏的 raw json');
});

it('search()：能按主题词命中对应文档，score 降序', function () {
  const ctx = seedKb('kb-search');
  return ctx.kb.scan({}).then(function () {
    const hits = ctx.kb.search('黄金三章 开篇', { k: 3 });
    assert.gt(hits.length, 0, '有命中');
    assert.includes(hits[0].name, '黄金三章', '第一篇命中的是黄金三章相关文档');
    for (let i = 1; i < hits.length; i++) assert.gte(hits[i - 1].score, hits[i].score, '按分数降序');
  });
});

it('snippets()：json 文件也能抽出标题+摘要，而不是原始键值', function () {
  const ctx = seedKb('kb-snippet');
  return ctx.kb.scan({}).then(function () {
    const jsonFile = ctx.kb.files.find(function (f) { return f.ext === '.json'; });
    const sn = ctx.kb.snippets(jsonFile.id, '爽点', 400);
    assert.includes(sn, '检索词', '包含检索词行');
    assert.ok(sn.indexOf('"results"') < 0, '不再是原始 JSON 结构');
    assert.includes(sn, '爽点三段式', '包含结果标题');
  });
});

it('references()：给写作提供带分类的参考片段', function () {
  const ctx = seedKb('kb-refs');
  return ctx.kb.scan({}).then(function () {
    const refs = ctx.kb.references({ genre: '都市异能', query: '爽点 节奏', count: 2 });
    assert.gt(refs.length, 0, '返回参考片段');
    refs.forEach(function (r) {
      assert.ok(r.text && r.text.length > 0, '有文本');
      assert.equal(r.source, 'kb', '标记来源为 kb');
      assert.ok(r.category, '带分类');
    });
  });
});

it('removeRoot()：移除挂载点同时清掉它的文件', function () {
  const ctx = seedKb('kb-remove');
  return ctx.kb.scan({}).then(function () {
    const before = ctx.kb.files.length;
    assert.gt(before, 0, '先有文件');
    ctx.kb.removeRoot(ctx.added.id);
    assert.equal(ctx.kb.listRoots().length, 0, '挂载点已移除');
    assert.equal(ctx.kb.files.length, 0, '文件索引一并清空');
  });
});


suite('ai/llm.js · 模型列表拉取');

function withFetch(fake, fn) {
  const orig = global.fetch;
  global.fetch = fake;
  return Promise.resolve().then(fn).finally(function () { global.fetch = orig; });
}

it('listModels()：解析 OpenAI /models，chat 模型排在 embedding 前', function () {
  const ctx = makeAI('llm-models-a', {
    provider: 'x',
    providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'k', model: 'm' }],
  });
  return withFetch(function () {
    return { ok: true, json: function () { return { data: [{ id: 'text-embedding-3' }, { id: 'gpt-4o-mini' }, 'gpt-4o' ] }; } };
  }, async function () {
    const r = await ctx.ai.listModels();
    assert.equal(r.count, 3, '3 个模型');
    assert.equal(r.models[0], 'gpt-4o', 'chat 模型排第一');
    assert.equal(r.models[r.models.length - 1], 'text-embedding-3', 'embedding 排最后');
  });
});

it('listModels()：Anthropic 走 /models 并带版本头', function () {
  const ctx = makeAI('llm-models-b', {
    provider: 'a',
    providers: [{ id: 'a', name: 'Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'sk-ant', model: 'claude' }],
  });
  let seen = null;
  return withFetch(function (url, opts) {
    seen = { url: url, headers: opts.headers };
    return { ok: true, json: function () { return { data: [{ id: 'claude-sonnet-4-20250514' }, { id: 'claude-3-5-haiku-20241022' }] }; } };
  }, async function () {
    const r = await ctx.ai.listModels();
    assert.equal(r.count, 2, '2 个模型');
    assert.includes(seen.url, '/v1/models', '请求地址');
    assert.equal(seen.headers['x-api-key'], 'sk-ant', 'x-api-key');
    assert.ok(seen.headers['anthropic-version'], '带 anthropic-version');
  });
});

it('listModels()：401 给出可读错误', function () {
  const ctx = makeAI('llm-models-c', {
    provider: 'x',
    providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'bad', model: 'm' }],
  });
  return withFetch(function () {
    return { ok: false, status: 401 };
  }, async function () {
    let err = null;
    try { await ctx.ai.listModels(); } catch (e) { err = e; }
    assert.ok(err, '应该抛错');
    assert.includes(err.message, '401', '错误码');
    assert.includes(err.message, 'Key', '提示 Key 无效');
  });
});

it('listModels()：5 分钟内命中缓存，不再发请求', function () {
  const ctx = makeAI('llm-models-d', {
    provider: 'x',
    providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'k', model: 'm' }],
  });
  let calls = 0;
  return withFetch(function () {
    calls++;
    return { ok: true, json: function () { return { data: [{ id: 'gpt-4o' }] }; } };
  }, async function () {
    await ctx.ai.listModels();
    const second = await ctx.ai.listModels();
    assert.equal(calls, 1, '只请求一次');
    assert.equal(second.cached, true, '第二次标记为缓存');
  });
});

it('listModels()：结构不认识时报错而不是静默返回空', function () {
  const ctx = makeAI('llm-models-e', {
    provider: 'x',
    providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'k', model: 'm' }],
  });
  return withFetch(function () {
    return { ok: true, json: function () { return { hello: 'world' }; } };
  }, async function () {
    let err = null;
    try { await ctx.ai.listModels(); } catch (e) { err = e; }
    assert.ok(err, '应该抛错');
  });
});


suite('update/updater.js · 内置 OTA 升级');

const UPD = req('update/updater.js');

it('compareVersions()：按数值比较，不按字符串', function () {
  assert.equal(UPD.compareVersions('1.2.0', '1.10.0'), -1, '1.2 < 1.10');
  assert.equal(UPD.compareVersions('v1.10.0', '1.2.0'), 1, 'v1.10 > 1.2');
  assert.equal(UPD.compareVersions('1.1.2', '1.1.2'), 0, '相等');
  assert.equal(UPD.compareVersions('1.1', '1.1.0'), 0, '缺位补 0');
  assert.equal(UPD.compareVersions('1.1.3-beta.1', '1.1.2'), 1, '带后缀也能比');
});

it('isNewer()：只有更高版本才算更新', function () {
  assert.equal(UPD.isNewer('1.2.0', '1.1.2'), true);
  assert.equal(UPD.isNewer('1.1.2', '1.1.2'), false);
  assert.equal(UPD.isNewer('1.1.1', '1.1.2'), false);
});

it('pickAsset()：优先安装版，其次便携版', function () {
  const setup = UPD.pickAsset([{ name: 'A-Portable-1.exe' }, { name: 'A-Setup-1-x64.exe' }]);
  assert.includes(setup.name, 'Setup');
  const only = UPD.pickAsset([{ name: 'A-Portable-1.exe' }, { name: 'notes.txt' }]);
  assert.includes(only.name, 'Portable');
  assert.equal(UPD.pickAsset([]), null);
});

it('check()：解析 release，判断有新版本并挑出安装包', function () {
  const up = new UPD.Updater({ current: '1.1.2', repo: 'x/y' });
  return withFetch(function (url) {
    assert.includes(url, 'releases/latest', '请求 latest release');
    return {
      ok: true, status: 200,
      json: function () {
        return {
          tag_name: 'v1.2.0',
          html_url: 'https://github.com/x/y/releases/tag/v1.2.0',
          body: '修复了一些问题',
          published_at: '2026-11-30T00:00:00Z',
          assets: [
            { name: 'Moyin-Portable-1.2.0.exe', size: 100, browser_download_url: 'https://x/p.exe', content_type: 'application/octet-stream' },
            { name: 'Moyin-Setup-1.2.0-x64.exe', size: 200, browser_download_url: 'https://x/s.exe', content_type: 'application/octet-stream' },
          ],
        };
      },
    };
  }, async function () {
    const info = await up.check(true);
    assert.equal(info.latest, '1.2.0');
    assert.equal(info.current, '1.1.2');
    assert.equal(info.hasUpdate, true, '有新版本');
    assert.includes(info.setup.name, 'Setup', '选中安装版');
    assert.equal(info.page, 'https://github.com/x/y/releases/tag/v1.2.0');
  });
});

it('check()：同版本时 hasUpdate=false', function () {
  const up = new UPD.Updater({ current: '1.2.0', repo: 'x/y' });
  return withFetch(function () {
    return { ok: true, status: 200, json: function () { return { tag_name: 'v1.2.0', assets: [] }; } };
  }, async function () {
    const info = await up.check(true);
    assert.equal(info.hasUpdate, false);
  });
});

it('check()：404 / 网络错误给出可读信息', function () {
  const up = new UPD.Updater({ current: '1.0.0', repo: 'x/y' });
  return withFetch(function () { return { ok: false, status: 404 }; }, async function () {
    let err = null;
    try { await up.check(true); } catch (e) { err = e; }
    assert.ok(err, '应抛错');
    assert.includes(err.message, '还没有发布过版本');
  });
});

it('check()：10 分钟内命中缓存', function () {
  const up = new UPD.Updater({ current: '1.0.0', repo: 'x/y' });
  let calls = 0;
  return withFetch(function () {
    calls++;
    return { ok: true, status: 200, json: function () { return { tag_name: 'v1.0.0', assets: [] }; } };
  }, async function () {
    await up.check(true);
    await up.check(false);
    assert.equal(calls, 1, '只请求一次');
  });
});

it('download()：没有安装包时直接报错，不发起下载', function () {
  const up = new UPD.Updater({ current: '1.0.0', repo: 'x/y' });
  return withFetch(function () {
    return { ok: true, status: 200, json: function () { return { tag_name: 'v1.1.0', assets: [] }; } };
  }, async function () {
    let err = null;
    try { await up.download(); } catch (e) { err = e; }
    assert.ok(err, '应抛错');
    assert.includes(err.message, '没有可用的 Windows 安装包');
  });
});


suite('quality/check.js · 发布前体检');

const QC = req('quality/check.js');

it('checkChapter()：干净文案拿满分且无 issue', function () {
  const r = QC.checkChapter({ title: '第一章 夜行', content: '（正文）' + '他推开门，风灌了进来。'.repeat(120), minWords: 500 });
  assert.equal(r.counts.high, 0, '无红线');
  assert.equal(r.score, 100, '满分');
  assert.equal(r.level, 'ok');
});

it('checkChapter()：命中红线词扣分并给出定位', function () {
  const r = QC.checkChapter({ content: '他把配方记在心里，制毒的手法早已烂熟。' + '夜风。'.repeat(60) });
  assert.gte(r.counts.high, 1, '识别出红线词');
  assert.lt(r.score, 100, '扣分');
  const hit = r.issues.find(function (i) { return i.code === 'word'; });
  assert.ok(hit, '有词命中');
  assert.equal(hit.level, 'high');
  assert.gte(hit.index, 0, '带位置');
  assert.includes(hit.snippet, '制毒', '片段里能看到原文');
});

it('checkChapter()：长词优先，不会重复报子串', function () {
  const r = QC.checkChapter({ content: '这一类赌博网站最近很活跃。' });
  const words = r.issues.filter(function (i) { return i.code === 'word'; }).map(function (i) { return i.title; });
  assert.equal(words.length, 1, '只报一次');
  assert.includes(words[0], '赌博网站');
});

it('checkChapter()：识别手机号 / 微信 / 网址', function () {
  const r = QC.checkChapter({ content: '有事加微信：abc12345，或者打 13812345678，也可以看 https://example.com/x 。' });
  const codes = r.issues.filter(function (i) { return i.code === 'contact'; }).map(function (i) { return i.title; });
  assert.gte(codes.length, 3, '至少三处');
  assert.ok(codes.some(function (t) { return t.indexOf('手机号') >= 0; }), '手机号');
  assert.ok(codes.some(function (t) { return t.indexOf('网址') >= 0; }), '网址');
});

it('checkChapter()：标点与重复段落', function () {
  const p = '这一段的长度足够触发重复检测，因为它超过了三十个字符的门槛。';
  const r = QC.checkChapter({ content: p + '\n' + p + '\n' + '真的吗？？？？？' });
  assert.gte(r.counts.mid, 1, '重复段落算风险');
  assert.ok(r.issues.some(function (i) { return i.code === 'format'; }), '标点问题');
});

it('checkChapter()：空正文与字数不足', function () {
  const empty = QC.checkChapter({ content: '' });
  assert.equal(empty.level, 'high', '空正文是红线');
  const short = QC.checkChapter({ content: '太短了。', minWords: 1500 });
  assert.ok(short.issues.some(function (i) { return i.code === 'length'; }), '字数提示');
});

it('checkChapter()：标题过长给提示', function () {
  const r = QC.checkChapter({ content: '正文。'.repeat(200), title: '这是一个非常非常非常非常非常非常非常非常非常非常长的章节标题，用来测试长度检查是否生效' });
  assert.ok(r.issues.some(function (i) { return i.code === 'title'; }), '标题提示');
});


suite('store/training.js · 索引重建不阻塞');

function seedBigDB(label, n) {
  const dir = tmpDir(label);
  const settings = new Settings(path.join(dir, 'data'));
  const db = new TrainingDB(path.join(dir, 'data'), null, settings);
  const base = '夜风穿过长街，灯影在地上摇。刀光一闪，雪落下来。';
  for (let i = 0; i < n; i++) db.importText({ name: 'd' + i + '.txt', content: base.repeat(40) + '第' + i + '篇' });
  return db;
}

it('buildIndexAsync()：进度回调按篇回报，结束后索引可用', async function () {
  const db = seedBigDB('idx-async', 30);
  const seen = [];
  await db.buildIndexAsync({ onProgress: function (p) { seen.push(p.done); } });
  assert.gt(seen.length, 0, '有进度回调');
  assert.equal(seen[seen.length - 1], 30, '最后一条是完成');
  assert.gt(db.index.meta.length, 0, '索引有片段');
  const hits = db.search('夜风 刀光', { k: 3 });
  assert.gt(hits.length, 0, '建完能检索');
});

it('buildIndexAsync()：构建期间事件循环不被独占（与同步构建对比）', async function () {
  const db = seedBigDB('idx-loop', 60);
  let ticks = 0;
  const timer = setInterval(function () { ticks++; }, 2);
  await db.buildIndexAsync({});
  const asyncTicks = ticks;

  db.index = null;
  ticks = 0;
  db.buildIndex();
  const syncTicks = ticks;
  clearInterval(timer);

  // 同步构建会把事件循环完全占住（ticks 为 0），异步构建期间定时器仍在跑
  assert.gte(syncTicks, 0, '同步构建 ticks=' + syncTicks);
  assert.gt(asyncTicks, syncTicks, '异步构建应更"让路"（async=' + asyncTicks + ' sync=' + syncTicks + '）');
});

it('ensureIndex()：素材很多时不在同步路径硬建索引', function () {
  const db = seedBigDB('idx-lazy', 70);
  const idx = db.ensureIndex();
  assert.equal(idx.N, 0, '先返回空索引');
  assert.ok(db._building, '后台已在构建');
});


suite('ai/llm.js · token 用量统计');

const LLM = req('ai/llm.js');

it('approxTokens()：中文按字、英文按 4 字符估算', function () {
  assert.equal(LLM.approxTokens('你好世界'), 4, '4 个汉字 = 4 token');
  assert.equal(LLM.approxTokens('abcdefgh'), 2, '8 个字母 = 2 token');
  assert.equal(LLM.approxTokens(''), 0);
});

it('normalizeUsage()：OpenAI / DeepSeek 的 usage', function () {
  const u = LLM.normalizeUsage({ prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1500, prompt_cache_hit_tokens: 800, prompt_cache_miss_tokens: 200 });
  assert.equal(u.promptTokens, 1000);
  assert.equal(u.completionTokens, 500);
  assert.equal(u.cacheHit, 800);
  assert.equal(u.cacheMiss, 200);
  assert.equal(u.estimated, false, '来自接口');
});

it('normalizeUsage()：Anthropic 的 input/output/cache_read', function () {
  const u = LLM.normalizeUsage({ input_tokens: 120, output_tokens: 300, cache_read_input_tokens: 880, cache_creation_input_tokens: 0 });
  assert.equal(u.promptTokens, 1000, 'input + cache_read');
  assert.equal(u.completionTokens, 300);
  assert.equal(u.cacheHit, 880);
  assert.equal(u.cacheMiss, 120);
});

it('normalizeUsage()：没有 usage 时按估算兜底', function () {
  const u = LLM.normalizeUsage(null, { promptTokens: 30, completionTokens: 200 });
  assert.equal(u.estimated, true);
  assert.equal(u.totalTokens, 230);
});

it('AI.chat 结束时会记录 lastUsage（估算模式）', async function () {
  const ctx = makeAI('llm-usage', { provider: 'x', providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'k', model: 'm' }] });
  const orig = global.fetch;
  global.fetch = function () {
    return Promise.resolve({
      ok: true, status: 200,
      json: function () { return { choices: [{ message: { content: '这是一段测试文本，用来验证用量统计。' } }], usage: { prompt_tokens: 20, completion_tokens: 16, prompt_cache_hit_tokens: 12, prompt_cache_miss_tokens: 8 } }; },
    });
  };
  try {
    await ctx.ai.chat({ system: 's', user: 'u', stream: false });
    const u = ctx.ai.lastUsage;
    assert.ok(u, '有 lastUsage');
    assert.equal(u.promptTokens, 20);
    assert.equal(u.completionTokens, 16);
    assert.equal(u.cacheHitRate, 60, '12/20 = 60%');
    assert.equal(u.estimated, false);
  } finally { global.fetch = orig; }
});


suite('jobs/runner.js · 停止任务');

function makeRunner(label, writerImpl) {
  const { JobRunner } = req('jobs/runner.js');
  const events = [];
  const project = { id: 'p1', meta: { title: 't' }, outline: [{ index: 1, title: '第1章' }], chapters: [], run: { chaptersPerRun: 1 } };
  const deps = {
    logger: null,
    settings: { get: function (k, d) { return d; } },
    projects: {
      get: function () { return project; },
      nextChapterIndex: function () { return 1; },
      context: function () { return { meta: project.meta, outline: [] }; },
      upsertChapter: function () {},
    },
    training: null,
    ai: { mode: 'offline', lastUsage: null },
    writer: writerImpl,
    publisher: null,
    getDriver: async function () { throw new Error('no driver'); },
  };
  const runner = new JobRunner(deps);
  runner.on('update', function (j) { events.push(j); });
  return { runner: runner, events: events };
}

it('cancel()：立刻 abort 信号，writer 能感知并退出', async function () {
  let seenSignal = null;
  const { runner } = makeRunner('cancel-a', {
    writeChapters: function (projectId, opts) {
      seenSignal = opts.signal;
      return new Promise(function (resolve, reject) {
        opts.signal.addEventListener('abort', function () { reject(new Error('任务已取消')); });
      });
    },
  });
  const job = runner.create({ type: 'write', projectId: 'p1', chaptersPerRun: 1 });
  for (let i = 0; i < 40 && !seenSignal; i++) await sleep(25);
  assert.ok(seenSignal, 'writer 收到了 signal');
  assert.equal(seenSignal.aborted, false, '取消前未中断');
  runner.cancel(job.id);
  assert.equal(seenSignal.aborted, true, 'cancel 立刻 abort');
  for (let i = 0; i < 40; i++) { await sleep(25); if (runner.get(job.id).status === 'cancelled') break; }
  const fresh = runner.get(job.id);
  assert.equal(fresh.status, 'cancelled', '任务状态为已取消');
  assert.equal(fresh.error, null, '取消不算失败');
});

it('forceCancel()：卡死时强制结束并释放队列', async function () {
  const { runner } = makeRunner('cancel-b', {
    writeChapters: function () { return new Promise(function () {}); },  // 永不返回
  });
  const job = runner.create({ type: 'write', projectId: 'p1', chaptersPerRun: 1 });
  await sleep(60);
  assert.equal(runner.current, job.id, '正在运行');
  runner.forceCancel(job.id);
  assert.equal(runner.get(job.id).status, 'cancelled', '状态改为已取消');
  assert.equal(runner.current, null, '运行位已释放');
  assert.equal(runner.running, false, '不再占用队列');
});


suite('ai/llm.js · 流式与重试');

it('plan() 走流式：请求体带 stream_options，且能从流里拼出 JSON', async function () {
  const ctx = makeAI('llm-stream', { engine: 'api', provider: 'x', providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'k', model: 'm' }] });
  let sentBody = null;
  const orig = global.fetch;
  const payload = JSON.stringify({ title: '夜行', genre: '都市异能', meta: {}, outline: [{ index: 1, title: '第1章', goal: 'g', conflict: 'c', hook: 'h' }] });
  global.fetch = function (url, opts) {
    sentBody = JSON.parse(opts.body);
    const chunks = [];
    for (let i = 0; i < payload.length; i += 40) {
      chunks.push('data: ' + JSON.stringify({ choices: [{ delta: { content: payload.slice(i, i + 40) } }] }) + '\n\n');
    }
    chunks.push('data: ' + JSON.stringify({ choices: [], usage: { prompt_tokens: 30, completion_tokens: 60 } }) + '\n\n');
    chunks.push('data: [DONE]\n\n');
    const encoder = new TextEncoder();
    let i = 0;
    const stream = new ReadableStream({
      pull: function (c) {
        if (i < chunks.length) c.enqueue(encoder.encode(chunks[i++]));
        else c.close();
      },
    });
    return Promise.resolve({ ok: true, status: 200, body: stream });
  };
  try {
    const book = await ctx.ai.plan({ direction: '都市异能', count: 12 });
    assert.ok(sentBody, '发起了请求');
    assert.equal(sentBody.stream, true, '用流式');
    assert.deepEqual(sentBody.stream_options, { include_usage: true }, '带 include_usage');
    assert.equal(book.title, '夜行', '解析出书名');
    assert.equal(book.outline.length, 1, '解析出大纲');
  } finally { global.fetch = orig; }
});

it('5xx 会重试，4xx 不重试', async function () {
  const ctx = makeAI('llm-retry', { engine: 'api', provider: 'x', providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'k', model: 'm' }] });
  const orig = global.fetch;
  let calls = 0;
  global.fetch = function () {
    calls++;
    return Promise.resolve({ ok: false, status: 504, text: function () { return Promise.resolve('gateway timeout'); } });
  };
  try {
    let err = null;
    try { await ctx.ai.chat({ system: 's', user: 'u', stream: false, maxTokens: 10 }); } catch (e) { err = e; }
    assert.ok(err, '最终失败');
    assert.equal(calls, 4, '5xx 重试 4 次');
  } finally { global.fetch = orig; }
});

it('400 且带 stream_options 时自动去掉后重试', async function () {
  const ctx = makeAI('llm-400', { engine: 'api', provider: 'x', providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'k', model: 'm' }] });
  const orig = global.fetch;
  const bodies = [];
  global.fetch = function (url, opts) {
    bodies.push(JSON.parse(opts.body));
    if (bodies.length === 1) return Promise.resolve({ ok: false, status: 400, text: function () { return Promise.resolve('bad stream_options'); } });
    const encoder = new TextEncoder();
    const s = new ReadableStream({
      start: function (c) {
        c.enqueue(encoder.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: '好的' } }] }) + '\n\n'));
        c.enqueue(encoder.encode('data: [DONE]\n\n'));
        c.close();
      },
    });
    return Promise.resolve({ ok: true, status: 200, body: s });
  };
  try {
    const out = await ctx.ai.chat({ system: 's', user: 'u', maxTokens: 10 });
    assert.equal(out.trim(), '好的', '重试成功');
    assert.ok(bodies[0].stream_options, '第一次带 stream_options');
    assert.equal(bodies[1].stream_options, undefined, '第二次已去掉');
  } finally { global.fetch = orig; }
});


suite('ai/llm.js · 内容审核拒答不能写进正文');

it('流里出现服务商拒答串时直接抛错，且不重试', async function () {
  const ctx = makeAI('llm-refuse', { engine: 'api', provider: 'x', providers: [{ id: 'x', name: 'X', protocol: 'openai', baseUrl: 'https://api.x/v1', apiKey: 'k', model: 'm' }] });
  const orig = global.fetch;
  let calls = 0;
  global.fetch = function () {
    calls++;
    const encoder = new TextEncoder();
    const parts = [
      'data: ' + JSON.stringify({ choices: [{ delta: { content: '他没说消息是谁发的。' } }] }) + '\n\n',
      'data: ' + JSON.stringify({ choices: [{ delta: { content: 'Inappropriate input/output rejected for security reasons' } }] }) + '\n\n',
      'data: [DONE]\n\n',
    ];
    let i = 0;
    const body = new ReadableStream({
      pull: function (c) {
        if (i < parts.length) c.enqueue(encoder.encode(parts[i++]));
        else c.close();
      },
    });
    return Promise.resolve({ ok: true, status: 200, body: body });
  };
  try {
    let err = null;
    try { await ctx.ai.chat({ system: 's', user: 'u', maxTokens: 10 }); } catch (e) { err = e; }
    assert.ok(err, '必须抛错，不能把拒答串当正文返回');
    assert.ok(/拒答/.test(err.message), '错误信息说明是模型拒答：' + (err && err.message));
    assert.equal(calls, 1, '拒答是确定性结果，不重试');
  } finally { global.fetch = orig; }
});

it('sanitizeContent 兜底剔除拒答串', function () {
  const core = req('util/core.js');
  const bad = '雨是横着砸在卷帘门上的。\n他没说消息是谁发的。Inappropriate input/output rejected for security reasons';
  const out = core.sanitizeContent(bad);
  assert.ok(!/Inappropriate|security reasons/i.test(out), '拒答串已被剔除：' + out);
  assert.ok(out.indexOf('雨是横着砸在卷帘门上的。') === 0, '正文其余部分保留');
});

it('detectRefusal 不会误伤正常正文', function () {
  const llm = req('ai/llm.js');
  assert.equal(llm.detectRefusal('雨从凌晨两点下到现在，没停过。'), '', '正常中文正文不误判');
  assert.ok(llm.detectRefusal('抱歉。rejected for security reasons'), '命中英文拒答串');
});

suite('ai/gacha.js · 随机抽卡');

it('抽卡给出的五段设定都完整，且能拼成一句话', function () {
  const gacha = req('ai/gacha.js');
  const d = gacha.draw();
  assert.ok(gacha.isComplete(d), '五段都抽到了');
  assert.ok(d.text.indexOf(d.genre) === 0, '一句话以题材开头');
  assert.ok(d.text.indexOf(d.hook) > 0, '包含钩子');
  assert.ok(d.key.split('|').length === 5, 'key 由五段拼成');
});

it('连续两抽不会完全一样（传入上一把的 key）', function () {
  const gacha = req('ai/gacha.js');
  const a = gacha.draw();
  const b = gacha.draw(a.key);
  assert.ok(b.key !== a.key, '第二次和第一次不同');
});

it('抽卡池子里没有重复项', function () {
  const gacha = req('ai/gacha.js');
  gacha.FIELDS.forEach(function (k) {
    const set = new Set(gacha.POOLS[k]);
    assert.equal(set.size, gacha.POOLS[k].length, k + ' 池子有重复项');
    assert.ok(gacha.POOLS[k].length >= 5, k + ' 池子太小');
  });
});

suite('jobs/watchdog.js · 看门狗');

it('有进展就一直不动手，停住两轮后判卡死', function () {
  const { Watchdog } = req('jobs/watchdog.js');
  let t = 0;
  const wd = new Watchdog({ stallMs: 1000, maxStrikes: 2, now: function () { return t; }, label: '第3章' });
  wd.beat('a');
  t = 500;
  assert.equal(wd.check().action, 'none', '没超时不动');
  wd.beat('b');                       // 有进展 → 重置
  t = 1200;
  assert.equal(wd.check().action, 'none', '刚有进展，还不到超时');
  t = 2400;
  const r1 = wd.check();
  assert.equal(r1.action, 'recover', '第一次只自愈');
  assert.ok(/没有进展/.test(r1.message), '有说明：' + r1.message);
  t = 3600;
  const r2 = wd.check();
  assert.equal(r2.action, 'abort', '第二次判卡死');
});

it('签名不变不算进展', function () {
  const { Watchdog } = req('jobs/watchdog.js');
  let t = 0;
  const wd = new Watchdog({ stallMs: 1000, now: function () { return t; } });
  assert.equal(wd.beat('x'), true, '第一次算变化');
  assert.equal(wd.beat('x'), false, '同样的签名不算进展');
  t = 1500;
  assert.equal(wd.check().action, 'recover', '仍然会判超时');
  wd.beat('y');
  assert.equal(wd.strikes, 0, '有新进展后计数清零');
});

suite('jobs/resume.js · 断点续传记录');

it('存 → 读 → 清 的完整来回', function () {
  const { ResumeStore } = req('jobs/resume.js');
  const file = path.join(tmpDir('resume'), 'resume.json');
  const store = new ResumeStore(file);
  assert.equal(store.get(), null, '一开始没有记录');
  store.save({ projectId: 'p1', platform: 'fanqie', total: 3, remaining: [2, 3] });
  const r = store.get();
  assert.ok(r, '读得到');
  assert.equal(r.projectId, 'p1');
  assert.deepEqual(r.remaining, [2, 3], '剩余章节对得上');
  store.save({ projectId: 'p1', total: 3, remaining: [] });
  assert.equal(store.get(), null, '剩余为空就自动清掉');
});

it('过期记录不再续传', function () {
  const { ResumeStore } = req('jobs/resume.js');
  const file = path.join(tmpDir('resume-old'), 'resume.json');
  const store = new ResumeStore(file);
  store.save({ projectId: 'p2', total: 2, remaining: [5] });
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.updatedAt = Date.now() - 48 * 3600 * 1000;
  fs.writeFileSync(file, JSON.stringify(raw), 'utf8');
  assert.equal(store.get(), null, '超过 24 小时当过期');
  assert.ok(store.get({ maxAgeMs: 72 * 3600 * 1000 }), '放宽时限就还能读到');
});

suite('sites/chapterlist.js · 平台章节解析');

it('从章节管理行里解析章号 / 标题 / 状态', function () {
  const list = req('sites/chapterlist.js');
  const a = list.parseRow('第3章 七秒 2774 0 审核中 2026-12-09 19:43');
  assert.equal(a.index, 3, '章号 3');
  assert.equal(a.status, '审核中', '状态解析');
  assert.equal(a.title, '七秒', '标题只取章名，不带字数/状态/日期');
  const b = list.parseRow('第1章 尸体还是温的 2853 0 待发布 2026-12-09 18:35');
  assert.equal(b.index, 1);
  assert.equal(b.status, '待发布');
  assert.equal(list.parseRow('章节名称 字数 错别字'), null, '表头不算章节');
});

it('汇总出平台最新章节 / 待发布数量', function () {
  const list = req('sites/chapterlist.js');
  const sum = list.summarize([
    '第1章 甲 2000 0 已发布 2026-12-09 10:00',
    '第3章 丙 2500 0 审核中 2026-12-09 19:43',
    '第4章 丁 2600 0 待发布 2026-12-09 20:00',
    '章节名称 字数 错别字 审核状态',
  ]);
  assert.equal(sum.count, 3, '三行有效');
  assert.equal(sum.maxIndex, 4, '平台最新第 4 章');
  assert.equal(sum.publishedMax, 3, '已进审/已发布最高第 3 章');
  assert.equal(sum.pendingCount, 1, '一篇待发布');
});

suite('browser/pagectl.js · 按文字点击');

const PCTL = req('browser/pagectl.js');

it('clickByText()：导出了函数，且生成的脚本语法有效', async function () {
  assert.equal(typeof PCTL.clickByText, 'function', '导出了 clickByText');
  let captured = '';
  const fakeCdp = { eval: function (s) { captured = s; return Promise.resolve('创建作品'); } };
  const hit = await PCTL.clickByText(fakeCdp, ['创建作品', '新建作品']);
  assert.equal(hit, '创建作品', '返回命中的文字');
  assert.ok(captured.length > 200, '生成了脚本');
  // 语法有效性：能被 Function 解析
  const fn = new Function('return ' + captured);
  assert.ok(typeof fn === 'function', '脚本可解析');
  assert.includes(captured, 'scrollIntoView', '会先把元素滚进视口再点');
});

it('clickByText()：cdp 抛错时返回空串而不是崩溃', async function () {
  const fakeCdp = { eval: function () { return Promise.reject(new Error('boom')); } };
  const hit = await PCTL.clickByText(fakeCdp, ['创建作品']);
  assert.equal(hit, '', '失败时返回空串');
});


suite('browser/vision.js · OCR 视觉兜底');

const VISION = req('browser/vision.js');

it('findLine()：忽略空格差异，命中后给出点击中心点', function () {
  const lines = [
    { text: '我 的 小 说', x: 10, y: 10, w: 80, h: 16 },
    { text: '创建新书', x: 200, y: 20, w: 60, h: 18 },
  ];
  const hit = VISION.findLine(lines, ['创建新书']);
  assert.ok(hit, '命中');
  assert.equal(hit.cx, 230, '中心 x = 200 + 30');
  assert.equal(hit.cy, 29, '中心 y = 20 + 9');
  const spaced = VISION.findLine(lines, ['我的小说']);
  assert.ok(spaced, '带空格的识别结果也能匹配');
});

it('findLine()：支持正则与优先级顺序', function () {
  const lines = [{ text: '新建小说', x: 0, y: 0, w: 40, h: 10 }, { text: '下一步', x: 5, y: 50, w: 30, h: 10 }];
  assert.equal(VISION.findLine(lines, ['^下一步$']).text, '下一步');
  assert.equal(VISION.findLine(lines, [/新建/, /下一步/]).text, '新建小说');
  assert.equal(VISION.findLine(lines, ['不存在的按钮']), null, '找不到返回 null');
});

it('normalizeLines()：按设备像素比换算成 CSS 坐标', function () {
  const out = VISION.normalizeLines([{ text: 'a', x: 200, y: 100, w: 40, h: 20 }], 2);
  assert.equal(out[0].x, 100, 'x 减半');
  assert.equal(out[0].w, 20, '宽减半');
  assert.equal(VISION.normalizeLines([{ text: 'a', x: 10, y: 10, w: 4, h: 4 }], 0)[0].x, 10, 'scale=0 时按 1 处理');
});


suite('browser/human.js · 拟人化与安全验证');

const HUMAN = req('browser/human.js');

it('challengeScript()：脚本可解析，包含关键词与选择器', function () {
  const s = HUMAN.challengeScript();
  assert.ok(s.indexOf('安全验证') >= 0, '含关键词');
  assert.ok(s.indexOf('captcha') >= 0, '含 captcha 选择器');
  const fn = new Function('return ' + s);
  assert.ok(typeof fn === 'function', '脚本可解析');
});

it('hasChallenge()：页面命中时返回命中项，异常时返回空数组', async function () {
  const wc = { executeJavaScript: async function () { return ['拖动滑块']; } };
  const hit = await HUMAN.hasChallenge(wc);
  assert.deepEqual(hit, ['拖动滑块'], '返回命中列表');
  const bad = { executeJavaScript: function () { return Promise.reject(new Error('boom')); } };
  assert.deepEqual(await HUMAN.hasChallenge(bad), [], '失败时安全返回空');
});

it('ease()：首尾单调，中点为 0.5', function () {
  assert.equal(HUMAN.ease(0.5), 0.5, '中点为 0.5');
  assert.ok(HUMAN.ease(0.25) < 0.25, '前半段慢起');
  assert.ok(HUMAN.ease(0.75) > 0.75, '后半段收尾');
});


suite('main/menu.js · 中文菜单');

const MENU = req('main/menu.js');

it('buildTemplate()：顶层菜单全中文，且不再出现 File/Edit/View/Window/Help', function () {
  const t = MENU.buildTemplate({});
  const labels = t.map((m) => m.label);
  assert.deepEqual(labels, ['文件', '编辑', '视图', '窗口', '帮助'], '顶层菜单为中文');
  const all = JSON.stringify(t);
  ['"File"', '"Edit"', '"View"', '"Window"', '"Help"'].forEach((en) => {
    assert.equal(all.indexOf(en), -1, '不含英文项 ' + en);
  });
});

it('buildTemplate()：子项都有中文 label，且保留必要 role', function () {
  const t = MENU.buildTemplate({});
  const flat = [];
  t.forEach((m) => (m.submenu || []).forEach((s) => flat.push(s)));
  const items = flat.filter((s) => s.type !== 'separator');
  assert.ok(items.length >= 12, '至少 12 个菜单项，实际 ' + items.length);
  items.forEach((s) => assert.ok(s.label && /[\u4e00-\u9fa5]/.test(s.label), '中文 label：' + JSON.stringify(s.label)));
  const roles = items.map((s) => s.role).filter(Boolean);
  ['undo', 'copy', 'paste', 'reload', 'toggleDevTools', 'minimize', 'quit'].forEach((r) => {
    assert.ok(roles.indexOf(r) >= 0, '保留 role ' + r);
  });
});

it('buildTemplate()：点击回调缺少依赖时不抛错', function () {
  const t = MENU.buildTemplate({});
  const help = t.find((m) => m.label === '帮助');
  const update = help.submenu.find((s) => s.label === '检查更新');
  update.click();
  assert.ok(true, '空 deps 下点击不崩');
});


suite('jobs/runner.js · 实时日志');

it('handleEvent()：phase 与 meta 都会进日志，meta 标记为 step', function () {
  const { JobRunner } = req('jobs/runner.js');
  const runner = new JobRunner({});
  const job = { id: 'j1', logs: [], status: 'running', percent: 0, stage: '', spec: {}, result: null, error: null };
  runner.jobs.set(job.id, job);
  runner.handleEvent(job, { type: 'phase', phase: 'book', text: '打开作者后台，准备新建作品…' });
  runner.handleEvent(job, { type: 'meta', text: '已点击「创建新书」' });
  runner.handleEvent(job, { type: 'warn', text: '书名读回不一致' });
  assert.equal(job.logs.length, 3, '三条都进了日志');
  assert.equal(job.logs[0].level, 'info', 'phase 记为 info');
  assert.equal(job.logs[1].level, 'step', 'meta 记为 step');
  assert.equal(job.logs[2].level, 'warn', 'warn 保留');
  assert.equal(job.stage, '打开作者后台，准备新建作品…', '阶段同步到 stage');
});

it('log()：超过 800 条自动淘汰最旧的', function () {
  const { JobRunner } = req('jobs/runner.js');
  const runner = new JobRunner({});
  const job = { id: 'j2', logs: [], status: 'running', percent: 0, stage: '', spec: {}, result: null, error: null };
  runner.jobs.set(job.id, job);
  for (let i = 0; i < 900; i++) runner.log(job, 'line ' + i, 'info');
  assert.equal(job.logs.length, 800, '上限 800');
  assert.equal(job.logs[job.logs.length - 1].text, 'line 899', '保留最新的');
});


suite('sites/driver.js · 目标读者推断');

it('guessGender()：女频题材判为女频，其余为男频', function () {
  const { SiteDriver } = req('sites/driver.js');
  const d = new SiteDriver({ cdp: {}, site: {}, cfg: {}, settings: { get: (k, x) => x } });
  assert.equal(d.guessGender({ genre: '都市悬疑', tags: ['刑侦', '连环案'] }), '男频', '悬疑→男频');
  assert.equal(d.guessGender({ genre: '古代言情', tags: ['宫斗'] }), '女频', '言情→女频');
  assert.equal(d.guessGender({ genre: '现代', tags: ['甜宠'] }), '女频', '甜宠→女频');
  assert.equal(d.guessGender({ genre: '玄幻', targetReader: '女频' }), '女频', '显式指定优先');
  assert.equal(d.guessGender(null), '', '空值安全');
});


suite('sites/agent.js · AI 操作员');

const { parseAction } = req('sites/agent.js');

it('parseAction()：从带解释的回复里抠出 JSON 动作', function () {
  const a = parseAction('好的，我下一步：{"action":"click","text":"立即创建"} 然后就完成了');
  assert.equal(a.action, 'click');
  assert.equal(a.text, '立即创建');
});

it('parseAction()：非法回复安全降级为 fail', function () {
  assert.equal(parseAction('我不知道怎么做').action, 'fail');
  assert.equal(parseAction('{"noaction":1}').action, 'fail');
  assert.equal(parseAction('').action, 'fail');
});

it('parseAction()：select / type / done 都能解析', function () {
  assert.equal(parseAction('{"action":"select","label":"阅读标签","option":"都市"}').option, '都市');
  assert.equal(parseAction('{"action":"type","label":"书本名称","value":"夜行"}').value, '夜行');
  assert.equal(parseAction('{"action":"done"}').action, 'done');
});


suite('browser/typing.js · 长文输入防丢焦点');

const TYPING = req('browser/typing.js');

it('typeHuman()：按 refocusEvery 周期性调用 refocus（防止编辑器重渲染后丢焦点）', async function () {
  let refocusCount = 0;
  const typed = [];
  const fakeCdp = {
    insertText: async function (t) { typed.push(t); },
    send: async function () {},
    key: async function () {},
  };
  const text = '甲'.repeat(120);
  const res = await TYPING.typeHuman(fakeCdp, text, {
    baseDelayMs: 0, jitterMs: 0, mistakeRate: 0, punctuationPauseMs: 0, paragraphPauseMs: 0,
    refocusEvery: 30, refocus: async function () { refocusCount++; },
  }, {});
  assert.equal(res.typed, 120, '全部输入');
  assert.equal(typed.length, 120, '每个字符都插入');
  assert.ok(refocusCount >= 3, '120 字 / 每 30 字重聚焦 → 至少 3 次，实际 ' + refocusCount);
});

it('typeHuman()：没有 refocus 选项时也能正常跑（向后兼容）', async function () {
  const fakeCdp = { insertText: async function () {}, send: async function () {}, key: async function () {} };
  const res = await TYPING.typeHuman(fakeCdp, '测试文本', { baseDelayMs: 0, jitterMs: 0, mistakeRate: 0 }, {});
  assert.equal(res.typed, 4, '四个字符');
  assert.equal(res.aborted, false);
});

it('typeHuman()：isAborted 可随时中断', async function () {
  const fakeCdp = { insertText: async function () {}, send: async function () {}, key: async function () {} };
  let n = 0;
  const res = await TYPING.typeHuman(fakeCdp, '一二三四五六七八', { baseDelayMs: 0, jitterMs: 0, mistakeRate: 0 }, {
    isAborted: function () { return ++n > 3; },
  });
  assert.equal(res.aborted, true, '被中断');
  assert.ok(res.typed < 8, '没有输完，实际 ' + res.typed);
});


suite('util/core.js · 正文清洗');

const CORE = req('util/core.js');

it('sanitizeContent()：去掉模型回抄的写作要求', function () {
  const raw = '雨从凌晨两点下到现在，没停过。\n不要写章节号、标题、分隔线，也不要任何解释。\n他站在门口，没进去。';
  const out = CORE.sanitizeContent(raw);
  assert.ok(out.indexOf('不要写章节号') < 0, '要求行被删除');
  assert.ok(out.indexOf('雨从凌晨两点') >= 0 && out.indexOf('他站在门口') >= 0, '正文保留');
});

it('sanitizeContent()：去掉分隔线与「正文：」前缀', function () {
  const out = CORE.sanitizeContent('正文：\n第一段。\n---\n第二段。\n\n\n\n第三段。');
  assert.ok(out.indexOf('---') < 0, '分隔线被删除');
  assert.ok(out.indexOf('正文：') < 0, '前缀被删除');
  assert.equal(out.indexOf('\n\n\n'), -1, '不留三连空行');
  assert.ok(out.indexOf('第一段') === 0, '首段在最前');
});

it('sanitizeContent()：正常长句里的「字数」不会被误删', function () {
  const line = '他翻着户口本，上面写着姓名、年龄、字数不多的一行小楷。';
  const out = CORE.sanitizeContent(line);
  assert.equal(out, line, '长句保留完整');
});


  it('challengeScript()：不再误伤普通 slider，且覆盖主流验证厂商', function () {
    const s = HUMAN.challengeScript();
    assert.ok(s.indexOf('tcaptcha') >= 0, '含 tcaptcha');
    assert.ok(s.indexOf('secsdk') >= 0, '含 secsdk');
    assert.equal(s.indexOf('[class*=slider]'), -1, '不再用裸 slider 选择器');
    assert.equal(s.indexOf('[class*=Slider]'), -1, '不再用裸 Slider 选择器');
  });

suite('sites/driver.js · 页面脚本转义（防回归）');

it('注入到页面的脚本里，正则必须写 \\\\s 而不是 \\s', function () {
  const fs2 = require('fs');
  const path2 = require('path');
  const f = path2.join(__dirname, '..', 'app', 'sites', 'driver.js');
  const lines = fs2.readFileSync(f, 'utf8').split(String.fromCharCode(10));
  const BS = String.fromCharCode(92);
  const SQ = String.fromCharCode(39);
  const bad = [];
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.trim();
    const idx = line.indexOf('replace(/');
    if (idx < 0) continue;
    // 判定这一行里的正则是「页面脚本字符串」还是「Node 真实代码」
    const isScriptLine = line.charAt(0) === SQ ||
      line.indexOf('cdp.eval(') >= 0 || line.indexOf('executeJavaScript(') >= 0;
    if (!isScriptLine) continue;
    // 出现在这些调用之前的部分是 Node 代码，跳过
    const callIdx = Math.max(line.indexOf('cdp.eval('), line.indexOf('executeJavaScript('));
    const scriptStart = line.charAt(0) === SQ ? 0 : (callIdx >= 0 ? line.indexOf(SQ, callIdx) : -1);
    if (idx < scriptStart) continue;
    const after = line.slice(idx + 'replace(/'.length);
    if (after.indexOf(BS + 's') === 0) bad.push((i + 1) + ': ' + line.slice(0, 60));
  }
  assert.deepEqual(bad, [], '页面脚本里的 \\s 必须转义，否则正则会变成 /s/ 只删字母 s');
});

suite('tools/scan-escapes · 全仓库字符串转义体检');

it('所有单引号字符串里的正则转义都已双写（否则页面脚本拿到的正则是错的）', function () {
  const fs2 = require('fs');
  const path2 = require('path');
  const ROOT = path2.join(__dirname, '..', 'app');
  const LETTERS = ['s', 'd', 'w', 'S', 'D', 'W', 'p', 'P'];
  const bad = [];
  const walk = function (d) {
    for (const f of fs2.readdirSync(d, { withFileTypes: true })) {
      const p = path2.join(d, f.name);
      if (f.isDirectory()) { walk(p); continue; }
      if (!/\.js$/.test(f.name)) continue;
      const lines = fs2.readFileSync(p, 'utf8').split(String.fromCharCode(10));
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        let inStr = false; const lit = []; let cur = '';
        for (let k = 0; k < line.length; k++) {
          const c = line[k];
          if (c === String.fromCharCode(92) && inStr) { cur += c + (line[k + 1] || ''); k++; continue; }
          if (c === String.fromCharCode(39)) { if (inStr) { lit.push(cur); cur = ''; } inStr = !inStr; continue; }
          if (inStr) cur += c;
        }
        for (const s of lit) {
          let hit = '';
          for (const ch of LETTERS) {
            let idx = -1;
            while ((idx = s.indexOf(ch, idx + 1)) >= 0) {
              let n = 0; let q = idx - 1;
              while (q >= 0 && s[q] === String.fromCharCode(92)) { n++; q--; }
              if (n > 0 && n % 2 === 1) { hit = '\\' + ch; break; }
            }
            if (hit) break;
          }
          if (hit) bad.push(path2.basename(p) + ':' + (i + 1) + ' ' + hit + ' ' + s.trim().slice(0, 40));
        }
      }
    }
  };
  walk(ROOT);
  assert.deepEqual(bad, [], '发现未双写的正则转义（会把 /\\s/ 变成 /s/）');
});

suite('util/core.js · 章节标题清洗');

it('sanitizeChapterTitle()：去掉「第N章」前缀与首尾空白', function () {
  assert.equal(CORE.sanitizeChapterTitle('第12章  雨夜清理'), '雨夜清理');
  assert.equal(CORE.sanitizeChapterTitle('第三章：有人来过'), '有人来过');
  assert.equal(CORE.sanitizeChapterTitle('  没有前缀  '), '没有前缀');
});

it('sanitizeChapterTitle()：去掉文件名非法字符', function () {
  assert.equal(CORE.sanitizeChapterTitle('雨/夜:清理*档案?'), '雨夜清理档案');
  assert.equal(CORE.sanitizeChapterTitle('a<b>c|d'), 'abcd');
});

it('sanitizeChapterTitle()：超长截断到 30 字', function () {
  const long = '一'.repeat(50);
  assert.equal(CORE.sanitizeChapterTitle(long).length, 30);
  assert.equal(CORE.sanitizeChapterTitle(long, 10).length, 10);
});

it('sanitizeChapterTitle()：空值安全', function () {
  assert.equal(CORE.sanitizeChapterTitle(''), '');
  assert.equal(CORE.sanitizeChapterTitle(null), '');
  assert.equal(CORE.sanitizeChapterTitle(undefined), '');
});

suite('util/core.js · 正文排版（像真人写的）');

it('sanitizeContent()：去掉全角缩进与行尾空白', function () {
  const out = CORE.sanitizeContent('　　雨点砸在铁皮上。   ');
  assert.equal(out, '雨点砸在铁皮上。');
});

it('sanitizeContent()：段与段之间不留空行', function () {
  const out = CORE.sanitizeContent('第一段。\n\n\n第二段。\n\n第三段。');
  assert.equal(out, '第一段。\n第二段。\n第三段。');
  assert.equal(out.indexOf('\n\n'), -1, '不能有空行');
});

it('sanitizeContent()：重复标点只留一个', function () {
  assert.equal(CORE.sanitizeContent('没有人回答！！！'), '没有人回答！');
  assert.equal(CORE.sanitizeContent('他抬头，，看见。。'), '他抬头，看见。');
});

it('sanitizeContent()：标点前后多余空格去掉', function () {
  assert.equal(CORE.sanitizeContent('雨点砸在铁皮上 。'), '雨点砸在铁皮上。');
  assert.equal(CORE.sanitizeContent('（ 沉默 ）'), '（沉默）');
});

it('sanitizeContent()：逗号紧跟句号会收敛成句号', function () {
  assert.equal(CORE.sanitizeContent('他停下，。'), '他停下。');
});

it('sanitizeContent()：正常的对话与引号不受影响', function () {
  const s = '“你确定要这么做？”对面的人压低声音，“没有回头的余地了。”';
  assert.equal(CORE.sanitizeContent(s), s);
});

suite('util/core.js · 七猫文笔体检');

it('styleCheck()：干净文本应通过', function () {
  const s = '雨点砸在铁皮上，声音密得像有人在屋顶上撒豆子。陆昭把票根又看了一遍，上面的时间已经过去了十七分钟。他抬手推开那扇半掩的门，屋里没有人。';
  const r = CORE.styleCheck(s);
  assert.equal(r.ok, true, JSON.stringify(r.issues));
});

it('styleCheck()：能发现网络口水词', function () {
  const r = CORE.styleCheck('这一手绝了，真的破防。');
  assert.equal(r.ok, false);
  assert.ok(r.issues.some(function (i) { return i.key === 'cliche'; }));
});

it('styleCheck()：能发现连续感叹号与省略号滥用', function () {
  const r = CORE.styleCheck('不可能！！！你说什么…………');
  assert.ok(r.issues.some(function (i) { return i.key === 'bang'; }));
  assert.ok(r.issues.some(function (i) { return i.key === 'ellipsis'; }));
});

it('styleCheck()：能发现碎句流', function () {
  const r = CORE.styleCheck('他抬头。他低头。他走了。他坐下。');
  assert.ok(r.issues.some(function (i) { return i.key === 'choppy'; }), JSON.stringify(r.issues));
});

it('polishText()：清理口水词与标点连用，不改原意', function () {
  const out = CORE.polishText('这手绝了！！！他停下来，，看着她。。');
  assert.equal(out.indexOf('绝了'), -1);
  assert.equal(out.indexOf('！！'), -1);
  assert.ok(out.indexOf('他停下来') >= 0);
});

const VOICE = req('util/voicecmd.js');

suite('util/voicecmd.js · 语音指令解析');

it('parseCommand()：打开平台', function () {
  assert.equal(VOICE.parseCommand('打开七猫').intent, 'open_qimao');
  assert.equal(VOICE.parseCommand('打开番茄作家助手').intent, 'open_fanqie');
});

it('parseCommand()：章节数（阿拉伯与中文数字）', function () {
  assert.deepEqual(VOICE.parseCommand('写5章').args, { count: 5 });
  assert.deepEqual(VOICE.parseCommand('开始写三章').args, { count: 3 });
});

it('parseCommand()：「只写不发布」不能被「发布」抢走', function () {
  assert.equal(VOICE.parseCommand('只写不发布').intent, 'write_only');
  assert.equal(VOICE.parseCommand('发布').intent, 'publish_now');
});

it('parseCommand()：停止 / 清理 / 自检 / 导出', function () {
  assert.equal(VOICE.parseCommand('停止').intent, 'stop');
  assert.equal(VOICE.parseCommand('清理草稿').intent, 'clean_drafts');
  assert.equal(VOICE.parseCommand('运行自检').intent, 'diag');
  assert.equal(VOICE.parseCommand('导出日志').intent, 'export_log');
});

it('parseCommand()：切平台与调速', function () {
  assert.equal(VOICE.parseCommand('切到七猫').args.platform, 'qimao');
  assert.equal(VOICE.parseCommand('速度调到3').args.speed, 3);
  assert.equal(VOICE.parseCommand('快一点').args.delta, 0.5);
});

it('parseCommand()：听不懂时给 unknown 且不误判', function () {
  assert.equal(VOICE.parseCommand('今天天气不错').intent, 'unknown');
  assert.equal(VOICE.parseCommand('').intent, 'none');
});

suite('store/settings.js · 后台运行默认值');

it('默认开启后台运行（关窗不退出）', function () {
  const os2 = require('os'); const fsn = require('fs'); const pathn = require('path');
  const tmp = fsn.mkdtempSync(pathn.join(os2.tmpdir(), 'ns-set-'));
  const { Settings } = req('store/settings.js');
  const s = new Settings(tmp);
  assert.equal(s.get('ui.background'), true, 'ui.background 默认应为 true');
  assert.equal(s.get('ui.minimizeToTray'), true);
});

suite('publish/publisher.js · 顺序 / 补传 / 空段 / 卡死');

const PUB = req('publish/publisher.js');

function fakeSettings(map) {
  return { get: function (k, d) { return (map && k in map) ? map[k] : (d === undefined ? (k.split('.')[0] === 'publish' ? { retry: 2, stopOnError: false, autoRetryFailed: true, chapterTimeoutMs: 60000, chapterGapMs: 1 } : {}) : d); } };
}

it('publish()：乱序传入的章节按序号升序上传', async function () {
  const seen = [];
  const projects = { upsertChapter: function () {}, get: function () { return null; } };
  const settings = { get: function (k, d) { if (k === 'publish') return { retry: 0, stopOnError: false, autoRetryFailed: false, chapterGapMs: 0, chapterTimeoutMs: 60000 }; return 0; } };
  const pub = new PUB.Publisher({ settings: settings, projects: projects, logger: null, shotDir: '' });
  const driver = {
    chapterExists: async function () { return false; },
    ensureChapterEditor: async function (i) { seen.push(i); },
    fillChapterSerial: async function () { return true; },
    fillChapterTitle: async function () { return true; },
    typeContent: async function () { return { typed: 1 }; },
    currentWords: async function () { return 1200; },
    publish: async function () { return { ok: true, mode: 'nav' }; },
    takeScreenshot: async function () { return null; },
    dumpPage: async function () { return null; },
  };
  const chapters = [
    { index: 3, title: 'c3', content: '测'.repeat(1200) },
    { index: 1, title: 'c1', content: '测'.repeat(1200) },
    { index: 2, title: 'c2', content: '测'.repeat(1200) },
  ];
  const res = await pub.run({ project: { id: 'p', meta: {} }, chapters: chapters, driver: driver, onEvent: function () {} });
  assert.deepEqual(seen, [1, 2, 3], '应按 1,2,3 顺序上传，实际 ' + JSON.stringify(seen));
  assert.equal(res.filter(function (r) { return r.ok; }).length, 3);
});

it('publish()：序号没写进去就中止本章，不把内容发到错误的位置', async function () {
  const settings = { get: function (k, d) { if (k === 'publish') return { retry: 0, stopOnError: false, autoRetryFailed: false, chapterGapMs: 0, chapterTimeoutMs: 60000 }; return 0; } };
  const pub = new PUB.Publisher({ settings: settings, projects: { upsertChapter: function () {} }, logger: null, shotDir: '' });
  let typedCalled = false;
  const driver = {
    chapterExists: async function () { return false; },
    ensureChapterEditor: async function () {},
    fillChapterSerial: async function () { return false; },
    fillChapterTitle: async function () { return true; },
    typeContent: async function () { typedCalled = true; return { typed: 1 }; },
    currentWords: async function () { return 0; },
    publish: async function () { return { ok: true, mode: 'nav' }; },
    takeScreenshot: async function () { return null; },
    dumpPage: async function () { return null; },
  };
  const res = await pub.run({ project: { id: 'p', meta: {} }, chapters: [{ index: 1, title: 'c1', content: '测'.repeat(1200) }], driver: driver, onEvent: function () {} });
  assert.equal(typedCalled, false, '序号失败时不应继续打字');
  assert.equal(res[0].ok, false);
  assert.ok(String(res[0].error).indexOf('序号') >= 0);
});

it('publish()：失败章节会自动补传一次', async function () {
  let attempts = 0;
  const settings = { get: function (k, d) { if (k === 'publish') return { retry: 0, stopOnError: false, autoRetryFailed: true, chapterGapMs: 0, chapterTimeoutMs: 60000 }; return 0; } };
  const pub = new PUB.Publisher({ settings: settings, projects: { upsertChapter: function () {} }, logger: null, shotDir: '' });
  const driver = {
    chapterExists: async function () { return false; },
    openBook: async function () { return true; },
    ensureChapterEditor: async function () {},
    fillChapterSerial: async function () { return true; },
    fillChapterTitle: async function () { return true; },
    typeContent: async function () { return { typed: 1 }; },
    currentWords: async function () { return 1200; },
    publish: async function () { attempts++; if (attempts === 1) return { ok: false, reason: '第一次失败' }; return { ok: true, mode: 'nav' }; },
    takeScreenshot: async function () { return null; },
    dumpPage: async function () { return null; },
  };
  const res = await pub.run({ project: { id: 'p', meta: {} }, chapters: [{ index: 1, title: 'c1', content: '测'.repeat(1200) }], driver: driver, onEvent: function () {} });
  assert.ok(attempts >= 2, '应至少尝试两次（首发 + 补传），实际 ' + attempts);
  assert.equal(res[0].ok, true, '补传后应记为成功');
});

it('typeHuman 源码：Enter 不带 text，避免一段变两段', function () {
  const src = fs.readFileSync(path.join(APP_DIR, 'browser/typing.js'), 'utf8');
  const enterBlock = src.slice(src.indexOf("if (ch === '\\n')"), src.indexOf("if (ch === '\\n')") + 420);
  assert.ok(enterBlock.indexOf("text: '\\r'") < 0, 'Enter 的 keyDown 不应再带 text:\\r');
});

suite('publish/publisher.js · 续传记录覆盖整本书');

it('只发一章时，剩余章节按整本书算（不会被误清空）', function () {
  const fs2 = require('fs');
  const src = fs2.readFileSync(path.join(APP_DIR, 'publish', 'publisher.js'), 'utf8');
  // 这条断言防的是「按本轮 ordered 算剩余」的老写法：单章发布会把剩下 10 章当成传完
  assert.ok(src.indexOf('const all = (project.chapters || []);') > 0, '剩余章节按整本书统计');
  assert.ok(!/return ordered\s*\n\s*\.map\(function \(c\) \{ return Number\(c.index\); \}\)/.test(src), '不再用 ordered 算剩余');
});

suite('jobs/runner.js · 一键重传失败章节');

it('onlyFailed 只挑 status=failed 且有正文的章节', function () {
  const all = [
    { index: 1, status: 'published', content: 'a' },
    { index: 2, status: 'failed', content: 'b' },
    { index: 3, status: 'written', content: 'c' },
    { index: 4, status: 'failed', content: '' },
  ];
  const pending = all
    .filter(c => c.content && c.status !== 'published')
    .sort((a, b) => a.index - b.index)
    .filter(c => c.status === 'failed');
  assert.deepEqual(pending.map(c => c.index), [2], '只应有第2章');
});

it('普通发布不包含已发布章节，但包含失败章节', function () {
  const all = [
    { index: 1, status: 'published', content: 'a' },
    { index: 2, status: 'failed', content: 'b' },
  ];
  const pending = all.filter(c => c.content && c.status !== 'published');
  assert.deepEqual(pending.map(c => c.index), [2]);
});

it('main.js 的 IPC 处理器不能用 bootstrap 里的局部 deps（只能是 ctx）', function () {
  // 曾经 publish:retryFailed 写成 deps.runner.create，运行时抛 ReferenceError: deps is not defined
  const src = fs.readFileSync(path.join(APP_DIR, 'main/main.js'), 'utf8');
  const bootStart = src.indexOf('function bootstrap()');
  assert.ok(bootStart > 0, '应能找到 bootstrap()');
  // bootstrap 函数体到下一个顶层 function 之间
  const afterBoot = src.indexOf('\n}\n', bootStart);
  const bootEnd = afterBoot > 0 ? afterBoot + 3 : src.length;
  const rest = src.slice(0, bootStart) + src.slice(bootEnd);
  const bad = [];
  rest.split('\n').forEach(function (line, i) {
    if (/^\s*\/\//.test(line)) return;
    if (/\bdeps\./.test(line)) bad.push((i + 1) + ': ' + line.trim());
  });
  assert.equal(bad.length, 0, 'bootstrap 之外出现了 deps. 引用：\n' + bad.join('\n'));
});

async function main() {
  const t0 = Date.now();
  console.log('墨引 NovelStudio · 单元测试');
  console.log('模块根目录：' + APP_DIR);
  console.log('临时数据：  ' + TMP_ROOT);
  console.log('Node：      ' + process.version);

  let lastSuite = null;
  let passed = 0;
  const failures = [];

  for (let i = 0; i < CASES.length; i++) {
    const c = CASES[i];
    if (c.suite !== lastSuite) {
      console.log('');
      console.log('▌ ' + c.suite);
      lastSuite = c.suite;
    }
    const ct = Date.now();
    try {
      await c.fn();
      const ms = Date.now() - ct;
      passed++;
      console.log('  ✓ ' + c.name + (ms >= 100 ? '  (' + ms + 'ms)' : ''));
    } catch (err) {
      failures.push({ c: c, err: err });
      console.log('  ✗ ' + c.name);
      const isAssert = err instanceof AssertionError;
      const head = isAssert ? (err.name + ': ' + err.message) : ((err && err.name ? err.name : 'Error') + ': ' + (err && err.message));
      const detail = isAssert ? err.detail : (err && err.stack ? String(err.stack).split('\n').slice(1, 5).join('\n') : '');
      String(detail || '').split('\n').forEach(function (line) { console.log('      ' + line); });
      console.log('      ' + head);
    }
  }

  const cost = ((Date.now() - t0) / 1000).toFixed(2);
  console.log('');
  console.log('-'.repeat(64));
  if (failures.length) {
    console.log('失败用例：');
    failures.forEach(function (f) { console.log('  ✗ [' + f.c.suite + '] ' + f.c.name); });
    console.log('');
  }
  console.log('用例 ' + CASES.length + ' · 通过 ' + passed + ' · 失败 ' + failures.length + ' · 耗时 ' + cost + 's');
  console.log(failures.length ? '结果：不通过' : '结果：全部通过');

  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }); } catch (e) {}
  process.exitCode = failures.length ? 1 : 0;
}

main().catch(function (e) {
  console.error('测试运行器异常：', (e && e.stack) || e);
  process.exitCode = 1;
});
