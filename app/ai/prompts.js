'use strict';

const PLAN_SCHEMA = [
  '{',
  '  "title": "书名，8字以内，有钩子",',
  '  "genre": "题材，如 都市异能/玄幻仙侠/悬疑灵异",',
  '  "subGenre": "子类型",',
  '  "tags": ["3-6个平台标签"],',
  '  "synopsis": "150-220字简介，前三句必须抓人",',
  '  "protagonist": { "name": "", "identity": "", "personality": "", "goal": "" },',
  '  "supporting": [{ "name": "", "role": "对手/盟友/长辈", "trait": "" }],',
  '  "goldenFinger": "金手指及其代价",',
  '  "worldview": "世界观一句话",',
  '  "tone": "文风基调",',
  '  "style": { "perspective": "叙述视角", "pacing": "节奏", "dialogueRatio": 0.35 },',
  '  "outline": [{ "index": 1, "title": "第1章 标题", "goal": "", "conflict": "", "twist": "", "hook": "" }]',
  '}',
].join('\n');

/**
 * 平台文风细则：七猫审核比番茄严格得多，要求文笔、逻辑、句子质量都过关。
 * 这里把差异写成硬性要求注入提示词，避免「能过番茄、被七猫打回」。
 */
const PLATFORM_STYLE = {
  qimao: [
    '【七猫审核硬性要求（务必逐条满足）】',
    'A. 文笔：用词准确、少用形容词堆砌；同一段里不要反复出现同一个词；不要网络口水词（绝了、破防、emo、yyds）。',
    'B. 句子：禁止碎句流（「他抬头。他低头。他走了。」），也禁止长到一口气读不完的复句；一句一个意思。',
    'C. 标点：只用常见的句号、逗号、问号、感叹号、引号；不要连用感叹号、不要用省略号拖节奏、不要通篇破折号。',
    'D. 情节：每章必须有推进（人物处境或关系发生变化），禁止原地打转、禁止大段回忆注水。',
    'E. 逻辑：人物行为要有动机，前后不能自相矛盾；伏笔要能回收。',
    'F. 描写：写具体动作与细节（手在做什么、周围有什么声音），不要空写「他很愤怒」「气氛很紧张」这种概括。',
    'G. 审核红线：不写血腥暴力细节、不写色情擦边、不写涉政涉恐、不美化犯罪、不出现真实品牌与真人姓名。',
    'H. 标题与正文都要通顺，不能有病句、错别字。',
  ],
  fanqie: [
    '【番茄风格】节奏快、爽点密、开篇强钩子；句子可以更短更直接。',
  ],
};

function styleGuideFor(platform) {
  const p = String(platform || '');
  if (/七猫|qimao/i.test(p)) return PLATFORM_STYLE.qimao;
  if (/番茄|fanqie/i.test(p)) return PLATFORM_STYLE.fanqie;
  return [];
}

function planPrompt({ direction, count = 12, platform, hot }) {
  return [
    '你是一位签约过千万字作品的网文主编，擅长为番茄小说、七猫中文网这类免费阅读平台设计开局。',
    '作者给出的方向与思路如下：',
    '"""',
    direction || '（作者未提供，请自行设计一个有市场嗅感的开局）',
    '"""',
    '平台：' + platform + '。请据此产出一份可直接上架的作品设定，并规划前 ' + count + ' 章的大纲。',
    '要求：',
    '1. 严格输出 JSON，不要解释、不要 Markdown 代码块标记。',
    '2. 书名要有强钩子，避免生僻字，控制在 8 个字以内。',
    '3. 简介前三句必须制造冲突或悬念，禁止空泛抒情。',
    '4. 每章大纲必须有明确目标、冲突、反转与结尾钩子，章与章之间要留因果链。',
    '5. 金手指必须带代价或限制，否则故事会失去张力。',
    hot ? '6. 当前热门元素（可参考，不要照抄）：' + hot : '',
  ].concat(styleGuideFor(platform).map(function (s) { return s.replace('审核硬性要求', '书名与简介的审核硬性要求'); })).concat([
    'JSON 结构：',
    PLAN_SCHEMA,
  ]).filter(Boolean).join('\n');
}

function chapterPrompt({ ctx, outlineItem, targetWords, refs, prevTail, platform }) {
  return [
    '你是这部作品的执笔作者，正在写第 ' + outlineItem.index + ' 章。',
    '【作品设定】',
    '书名：' + ctx.meta.title + '｜题材：' + ctx.meta.genre + '｜基调：' + ctx.meta.tone,
    '主角：' + ctx.meta.protagonist.name + '（' + ctx.meta.protagonist.identity + '，' + ctx.meta.protagonist.personality + '）',
    '金手指：' + ctx.meta.goldenFinger,
    '世界观：' + ctx.meta.worldview,
    '【本章大纲】',
    '标题：' + outlineItem.title,
    '目标：' + outlineItem.goal + '｜冲突：' + outlineItem.conflict + '｜反转：' + outlineItem.twist + '｜钩子：' + outlineItem.hook,
    prevTail ? '【上一章结尾】\n' + prevTail : '',
    refs && refs.length ? '【风格参考（仅学语感与节奏，禁止照抄句子）】\n' + refs.map((r, i) => (i + 1) + '. ' + r.text).join('\n') : '',
    '【写作要求】',
    '1. 字数控制在 ' + Math.round(targetWords * 0.92) + '-' + Math.round(targetWords * 1.08) + ' 个汉字。',
    '2. ' + (ctx.style.perspective || '第三人称') + '，' + (ctx.style.pacing || '快节奏') + '，对话占比约 ' + Math.round((ctx.style.dialogueRatio || 0.35) * 100) + '%。',
    '3. 开篇 150 字内必须给出画面或冲突；结尾必须有钩子，不要总结陈词。',
    '4. 段落短，手机阅读友好，每段 1-3 句，段与段之间不要空行。',
    '5. 像正常网文作者那样行文：句子长短交错、连贯推进，不要一句一断的短句堆叠；不要用感叹号、破折号、省略号堆情绪，标点克制自然。',
    '6. 不要写「他抬头。他低头。他走了。」这种碎句流，也不要通篇整齐地对仗。',
    '7. 只输出小说正文本身：第一句就是故事内容，最后一句就是故事内容。',
    '8. 禁止出现「第几章」「本章完」「字数」「以上」之类字样，禁止输出任何说明、提纲或自我点评。',
  ].concat(styleGuideFor(platform)).filter(Boolean).join('\n');
}

function summaryPrompt({ title, content }) {
  return [
    '请用不超过 80 字概括这一章发生了什么（只写事件与结果，便于后文衔接）：',
    '章节：' + title,
    '正文：',
    content.slice(0, 4000),
  ].join('\n');
}

function materialPrompt({ name, sample, category, stats }) {
  return [
    '你是网文数据标注员。请分析下面这段训练素材，判断它适合归入哪个题材，并提炼可复用的写作技法。',
    '当前启发式归类：' + category,
    '文本统计：' + JSON.stringify(stats || {}),
    '素材节选：',
    '"""',
    String(sample || '').slice(0, 3000),
    '"""',
    '严格输出 JSON：{"category":"题材（玄幻仙侠/都市异能/科幻末世/悬疑灵异/历史军事/游戏竞技/言情甜宠/古言宅斗/综合素材 之一）","tags":["3-6个标签"],"summary":"60字以内的素材摘要","techniques":["3条可复用技法"]}',
  ].join('\n');
}

module.exports = { planPrompt, chapterPrompt, summaryPrompt, materialPrompt };
