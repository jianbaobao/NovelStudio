'use strict';
/**
 * 中文语音指令解析（纯函数，方便单测）。
 * 返回 { intent, args, reply }
 */
const NUM = { '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };
function toNumber(s) {
  if (!s) return null;
  const m = String(s).match(/(\d+)/);
  if (m) return Number(m[1]);
  const c = String(s).match(/[一二两三四五六七八九十]/);
  if (c) return NUM[c[0]] || null;
  return null;
}
const RULES = [
  { intent: 'open_fanqie', test: /番茄|fanqie/i, reply: '打开番茄作家助手' },
  { intent: 'open_qimao', test: /七猫|qimao/i, reply: '打开七猫作家助手' },
  { intent: 'stop', test: /停止|停下|取消任务|中断/, reply: '停止任务' },
  { intent: 'help', test: /帮助|能做什么|有什么功能|指令列表/, reply: '我可以听懂这些指令' },
  { intent: 'clean_drafts', test: /清理|删除.*草稿|清空.*草稿|清掉.*草稿/, reply: '清理测试草稿' },
  { intent: 'diag', test: /自检|体检|检查环境|诊断/, reply: '运行环境自检' },
  { intent: 'export_log', test: /导出.*日志|日志.*导出|保存日志/, reply: '导出日志' },
  // 「只写 / 不发布」必须先于「发布」，否则会被「发布」抢走
  { intent: 'write_only', test: /只写|不发布|别发布|写作|写小说|开始写|写几?章|生成章节|创作/, reply: '开始创作' },
  { intent: 'publish_now', test: /发布|上架|上传/, reply: '发布章节' },
  { intent: 'set_chapters', test: /(写|生成|来|发布|上架).{0,4}(\d+|[一二两三四五六七八九十])\s*章/, reply: '设置章节数' },
  { intent: 'set_platform', test: /平台.*(番茄|七猫)|切到(番茄|七猫)|换成(番茄|七猫)/, reply: '切换平台' },
  { intent: 'set_speed', test: /速度|打字速度|慢一点|快一点/, reply: '调整打字速度' },
  { intent: 'open_view', test: /打开(设置|创作台|章节|素材|浏览器|作品设定)/, reply: '切换页面' },
];
const VIEWS = {
  '设置': 'settings', '创作台': 'studio', '章节': 'chapters',
  '素材': 'materials', '浏览器': 'browser', '作品设定': 'meta',
};
function parseCommand(text) {
  const raw = String(text || '').trim();
  if (!raw) return { intent: 'none', args: {}, reply: '' };
  const t = raw.replace(/\s+/g, '');

  // 先处理带数字/平台的细则，避免被通用规则抢走
  if (/番茄|fanqie/i.test(t) && /平台|切到|换成/.test(t)) return { intent: 'set_platform', args: { platform: 'fanqie' }, reply: '切到番茄' };
  if (/七猫|qimao/i.test(t) && (/平台|切到|换成/.test(t))) return { intent: 'set_platform', args: { platform: 'qimao' }, reply: '切到七猫' };

  const mChap = t.match(/(?:写|生成|来|发布|上架|更新)(?:个|\d*)?(\d+|[一二两三四五六七八九十])\s*章/);
  if (mChap) {
    const n = toNumber(mChap[1]);
    if (n) return { intent: 'set_chapters', args: { count: n }, reply: '把章节数设为 ' + n };
  }
  const mSpeed = t.match(/(?:速度|打字速度)(?:调到|设为|改成)?(\d+(?:\.\d+)?)/);
  if (mSpeed) return { intent: 'set_speed', args: { speed: Number(mSpeed[1]) }, reply: '打字速度设为 ' + mSpeed[1] + '×' };
  if (/慢一点|慢点/.test(t)) return { intent: 'set_speed', args: { delta: -0.5 }, reply: '打字速度慢一点' };
  if (/快一点|快点/.test(t)) return { intent: 'set_speed', args: { delta: 0.5 }, reply: '打字速度快一点' };

  for (let i = 0; i < RULES.length; i++) {
    const r = RULES[i];
    if (r.intent === 'set_chapters' || r.intent === 'set_platform' || r.intent === 'set_speed') continue;
    if (r.intent === 'open_view') {
      const m = t.match(/打开(设置|创作台|章节|素材|浏览器|作品设定)/);
      if (m) return { intent: 'open_view', args: { view: VIEWS[m[1]] }, reply: '打开' + m[1] };
      continue;
    }
    if (r.test.test(t)) return { intent: r.intent, args: {}, reply: r.reply };
  }
  return { intent: 'unknown', args: {}, reply: '没听懂：' + raw };
}
const HELP_TEXT = [
  '打开番茄 / 打开七猫',
  '开始写 3 章（或"写五章"）',
  '只写不发布 / 发布',
  '停止',
  '清理草稿 / 运行自检 / 导出日志',
  '切到七猫 / 切到番茄',
  '速度调到 3 / 快一点 / 慢一点',
  '打开设置 / 打开章节 / 打开素材',
].join('；');
module.exports = { parseCommand, HELP_TEXT };
