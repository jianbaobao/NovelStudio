'use strict';

/**
 * Novel Studio —— 小说内核插件（app/kernel/plugins/novel.js）

 * 内核契约：
 *   - kernel.register({id, group, title, desc, params, danger, tags, run})
 *   - kernel.ctx.ai.chatTools(messages, tools, opts) -> {text, toolCalls, usage}
 *     所有生成传 tools=[]，取 .text；opts 透传 onEvent
 *   - kernel.ctx.projects.get(id) / update(id, patch)
 *   - kernel.ctx.settings.get('novel.styleNotes') 作为全局风格偏好（容错降级）
 *   - 每个 run 内部 try/catch，错误抛出供 IPC 包装层上报
 *   - novel:analyze 纯本地计算，不调模型
 *
 * 导出：register(kernel) 与 NOVEL_TOOLS。
 */

const {
  countWords,
  sanitizeContent,
  sanitizeChapterTitle,
  styleCheck,
  truncate,
} = require('../../util/core.js');

const GROUP = '小说';
const DEFAULT_TARGET_WORDS = 3000;
const PREV_TAIL_CHARS = 900;
const OPENING_CHARS = 400;
const MAX_PREV_CHAPTERS = 3;
const SUMMARY_MAX_CHARS = 120;
const DEFAULT_SYSTEM = '你是资深中文网络小说作者和主编，擅长番茄小说、七猫中文网风格，文笔干净、节奏明快；只输出要求的内容，不加任何说明、点评或元话语。';

function stripFence(s) {
  let out = String(s == null ? '' : s).trim();
  const FENCE = '```';
  if (out.startsWith(FENCE)) {
    const nl = out.indexOf('\n');
    out = nl >= 0 ? out.slice(nl + 1) : out.slice(FENCE.length);
  }
  if (out.endsWith(FENCE)) out = out.slice(0, -FENCE.length);
  return out.trim();
}

function extractJson(text) {
  if (!text) throw new Error('模型返回为空');
  let s = stripFence(text);
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) s = s.slice(first, last + 1);
  try { return JSON.parse(s); }
  catch (e) {
    const relaxed = s.replace(/,\s*([}]])/g, '$1');
    return JSON.parse(relaxed);
  }
}

function isPlainObject(v) {
  return v && typeof v === 'object' && !Array.isArray(v);
}

function getProject(ctx, projectId) {
  if (!ctx || !ctx.projects || typeof ctx.projects.get !== 'function') {
    throw new Error('kernel.ctx.projects.get 不可用');
  }
  const p = ctx.projects.get(projectId);
  if (!p) throw new Error('项目不存在：' + String(projectId));
  return p;
}

function chapterByIndex(project, index) {
  const list = project && project.chapters || [];
  for (let i = 0; i < list.length; i++) {
    if (list[i] && list[i].index === index) return list[i];
  }
  return null;
}

function prevTails(project, targetIndex, count) {
  const list = (project && project.chapters || [])
    .filter(function (c) {
      return c && c.content && typeof c.index === 'number' && c.index < targetIndex;
    })
    .sort(function (a, b) { return a.index - b.index; });
  const picked = list.slice(Math.max(0, list.length - count));
  return picked.map(function (c) {
    return { index: c.index, title: c.title || '', tail: c.content.slice(-PREV_TAIL_CHARS) || '' };
  });
}

function readStyleNotes(ctx) {
  const getters = [];
  if (ctx && ctx.settings && typeof ctx.settings.get === 'function') {
    getters.push(function () { return ctx.settings.get('novel.styleNotes'); });
  }
  if (ctx && ctx.ai && ctx.ai.settings && typeof ctx.ai.settings.get === 'function') {
    getters.push(function () { return ctx.ai.settings.get('novel.styleNotes'); });
  }
  if (ctx && ctx.ai && typeof ctx.ai.get === 'function') {
    getters.push(function () { return ctx.ai.get('novel.styleNotes'); });
  }
  if (ctx && ctx.config && typeof ctx.config.get === 'function') {
    getters.push(function () { return ctx.config.get('novel.styleNotes'); });
  }
  for (let i = 0; i < getters.length; i++) {
    try {
      const v = getters[i]();
      if (v != null && String(v).trim()) return String(v);
    } catch (e) { /* 忽略单个读取途径的失败，尝试下一条 */ }
  }
  try {
    if (ctx && ctx.ai && ctx.ai.settings && ctx.ai.settings.data) {
      const v = ctx.ai.settings.data.novel && ctx.ai.settings.data.novel.styleNotes;
      if (v != null && String(v).trim()) return String(v);
    }
  } catch (e) { /* ignore */ }
  return '';
}

const PLATFORM_GUIDE = {
  fanqie: ['【番茄风格】节奏快、爽点密、开篇强钩子；句子可以更短更直接。'],
  qimao: [
    '【七猫审核硬性要求（务必逐条满足）】',
    'A. 文笔：用词准确、少用形容词堆砌；同一段里不要反复出现同一个词；不要网络口水词（绝了、破防、emo、yyds）。',
    'B. 句子：禁止碎句流，也禁止长到一口气读不完的复句；一句一个意思。',
    'C. 标点：只用常见的句号、逗号、问号、感叹号、引号；不要连用感叹号、不要用省略号拖节奏、不要通篇破折号。',
    'D. 情节：每章必须有推进（人物处境或关系发生变化），禁止原地打转、禁止大段回忆注水。',
    'E. 逻辑：人物行为要有动机，前后不能自相矛盾；伏笔要能回收。',
    'F. 描写：写具体动作与细节，不要空写「他很愤怒」「气氛很紧张」这种概括。',
    'G. 审核红线：不写血腥暴力细节、不写色情擦边、不写涉政涉恐、不美化犯罪、不出现真实品牌与真人姓名。',
    'H. 标题与正文都要通顺，不能有病句、错别字。',
  ],
};

function platformGuideLines(platform) {
  const p = String(platform || '');
  if (/七猫|qimao/i.test(p)) return PLATFORM_GUIDE.qimao;
  if (/番茄|fanqie/i.test(p)) return PLATFORM_GUIDE.fanqie;
  return [];
}

function styleLines(project, override, styleNotes) {
  const s = Object.assign({}, project && project.style, override || {});
  const lines = [];
  lines.push('【写作风格（逐条遵照）】');
  lines.push('- 视角：' + (s.perspective || '第三人称') + '；时态：' + (s.tense || '过去时') + '；节奏：' + (s.pacing || '快节奏') + '；对话占比约 ' + Math.round((Number(s.dialogueRatio) || 0.35) * 100) + '%。');
  if (Array.isArray(s.bannedWords) && s.bannedWords.length) lines.push('- 禁用词：' + s.bannedWords.join('、') + '。');
  if (s.notes) lines.push('- 作者备注：' + s.notes);
  if (styleNotes) lines.push('- 全局风格偏好（settings.novel.styleNotes）：' + styleNotes);
  const guide = platformGuideLines(project && project.run && project.run.platform);
  if (guide.length) lines.push('- 平台文风：' + guide.join(' '));
  return lines.join('\n');
}

async function chat(ctx, userText, onEvent, systemText) {
  if (!ctx || !ctx.ai || typeof ctx.ai.chatTools !== 'function') {
    throw new Error('kernel.ctx.ai.chatTools 不可用');
  }
  const res = await ctx.ai.chatTools(
    [
      { role: 'system', content: systemText || DEFAULT_SYSTEM },
      { role: 'user', content: userText }
    ],
    [],
    { onEvent: onEvent }
  );
  let text = res && res.text != null ? String(res.text) : '';
  text = stripFence(text).trim();
  if (!text) throw new Error('模型返回空内容');
  return text;
}

async function chatJson(ctx, userText, onEvent, systemText) {
  const text = await chat(ctx, userText, onEvent, systemText || '你是资深网文主编，只输出严格 JSON，不要 Markdown 代码块标记，不要任何解释。');
  return extractJson(text);
}

/* ---------- 能力实现 ---------- */

async function runOutline(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const styleNotes = readStyleNotes(ctx);
  const meta = project.meta || {};
  const outline = project.outline || [];
  const chaptersHint = Number.isInteger(p.chapters) ? p.chapters : (outline.length || 30);
  const user = [
    '请为下面这部小说生成/重构全书大纲（分卷+章节要点）。',
    '',
    '【作品方向】' + (project.direction || '（未提供）'),
    '【现有设定】',
    '- 书名：' + (meta.title || '（未定）'),
    '- 题材：' + (meta.genre || ''),
    '- 基调：' + (meta.tone || ''),
    '- 主角：' + (meta.protagonist && meta.protagonist.name ? meta.protagonist.name + '（' + (meta.protagonist.identity || '') + '，' + (meta.protagonist.personality || '') + '）' : '（未定）'),
    '- 金手指：' + (meta.goldenFinger || '（未定）'),
    '- 世界观：' + (meta.worldview || '（未定）'),
    '【已有大纲】' + (outline.length ? JSON.stringify(outline, null, 2) : '（无）'),
    '',
    '【本次要求】',
    '1. 只输出严格 JSON，不要 Markdown 代码块标记，不要任何解释。',
    '2. 按卷组织：每卷含 volume/title/intro/chapters；每章含 index/title/goal/conflict/twist/hook。',
    '3. 大纲覆盖全书，不设人为章数上限。本次规划约 ' + chaptersHint + ' 章；如已有大纲，在其基础上重构、补齐，并保持章与章之间的因果链。',
    '4. 每章必须有明确目标、冲突、反转与结尾钩子。书名控制在 8 字以内，有钩子，避免生僻字。',
    '',
    styleLines(project, p.style, styleNotes),
    '',
    'JSON 结构：{"title":"书名","volumes":[{"volume":1,"title":"卷名","intro":"卷简介","chapters":[{"index":1,"title":"第1章 标题","goal":"本章目标","conflict":"本章冲突","twist":"反转","hook":"结尾钩子"}]}]}',
  ].join('\n');
  const data = await chatJson(ctx, user, h);
  const volumes = Array.isArray(data.volumes) ? data.volumes : (Array.isArray(data.outline) ? data.outline : []);
  const chaptersCount = volumes.reduce(function (s, v) {
    return s + (Array.isArray(v.chapters) ? v.chapters.length : 0);
  }, 0);
  return {
    projectId: project.id,
    title: data.title || meta.title || '未命名作品',
    volumes: volumes,
    chapters: chaptersCount,
    source: 'api',
  };
}

async function runContinue(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const context = ctx.projects.context ? ctx.projects.context(project.id) : null;
  const styleNotes = readStyleNotes(ctx);
  const chapters = (project.chapters || []).slice().sort(function (a, b) { return a.index - b.index; });
  // chapterIndex 为「要续写的目标章」：缺省时自动取下一章（优先 ctx.projects.context().nextIndex）。
  const targetIndex = Number.isInteger(p.chapterIndex) ? p.chapterIndex
    : (context && Number.isInteger(context.nextIndex) ? context.nextIndex
      : (chapters.length ? chapters[chapters.length - 1].index + 1 : 1));
  if (!Number.isInteger(targetIndex) || targetIndex < 1) throw new Error('chapterIndex 必须是从 1 开始的整数');
  const targetWords = Math.max(200, Number(p.targetWords) || DEFAULT_TARGET_WORDS);
  const meta = project.meta || {};
  const goalItem = (project.outline || []).find(function (o) { return o.index === targetIndex; });
  const prev = prevTails(project, targetIndex, MAX_PREV_CHAPTERS);
  const cur = chapterByIndex(project, targetIndex);
  const opening = cur && cur.content ? truncate(cur.content.slice(0, OPENING_CHARS), OPENING_CHARS) : '';

  const prevBlock = prev.map(function (c) {
    return '第' + c.index + '章《' + c.title + '》结尾：\n' + c.tail;
  }).join('\n\n');

  const user = [
    '你是这部作品的执笔作者，正在撰写第 ' + targetIndex + ' 章草稿（按前文续写下一章）。',
    '',
    '【作品设定】',
    '- 书名：' + (meta.title || '（未定）') + '｜题材：' + (meta.genre || '') + '｜基调：' + (meta.tone || ''),
    '- 主角：' + (meta.protagonist && meta.protagonist.name ? meta.protagonist.name + '（' + (meta.protagonist.identity || '') + '，' + (meta.protagonist.personality || '') + '）' : '（未定）'),
    '- 金手指：' + (meta.goldenFinger || '（未定）') + '｜世界观：' + (meta.worldview || '（未定）'),
    '【本章目标】' + (goalItem ? '标题：' + goalItem.title + '；目标：' + goalItem.goal + '；冲突：' + goalItem.conflict + '；反转：' + goalItem.twist + '；钩子：' + goalItem.hook : '（无现成大纲，请自行设计本章冲突与结尾钩子）'),
    prevBlock ? '\n【前文结尾（用于衔接，不要照抄进正文）】\n' + prevBlock : '',
    opening ? '\n【本章已有开头（请承接下去）】\n' + opening : '',
    '【写作要求】',
    '1. 目标字数约 ' + targetWords + ' 汉字；功能与篇幅不设人为上限，写足为止。',
    '2. 开篇 150 字内必须给出画面或冲突；结尾必须留钩子，不要总结陈词。',
    styleLines(project, p.style, styleNotes),
    '3. 只输出小说正文：第一句就是故事内容，最后一句就是故事内容。禁止出现「第几章」「本章完」「字数」「以上」之类字样，禁止输出任何说明、提纲或自我点评。',
    '',
    '请直接输出正文。',
  ].join('\n');
  const draft = sanitizeContent(await chat(ctx, user, h)).trim();
  if (!draft) throw new Error('生成的草稿为空');
  const summary = truncate(draft.replace(/\s/g, ''), SUMMARY_MAX_CHARS);
  return {
    projectId: project.id,
    chapterIndex: targetIndex,
    targetWords: targetWords,
    draft: draft,
    summary: summary,
    words: countWords(draft),
    context: { prevIndexes: prev.map(function (c) { return c.index; }), hasOpening: !!opening },
    source: 'api',
  };
}

async function runSaveChapter(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const index = Number(p.chapterIndex);
  if (!Number.isFinite(index)) throw new Error('chapterIndex 必须是数字');
  const content = sanitizeContent(String(p.content || ''));
  if (!content.trim()) throw new Error('内容为空，无法保存');
  const existing = chapterByIndex(project, index);
  const title = p.title ? sanitizeChapterTitle(String(p.title), 40) : (existing && existing.title ? existing.title : '第' + index + '章');
  const now = Date.now();
  const chap = {
    index: index,
    title: title,
    content: content,
    status: existing ? existing.status : 'draft',
    updatedAt: now,
    createdAt: existing ? existing.createdAt : now,
  };
  const chapters = (project.chapters || []).slice();
  const i = chapters.findIndex(function (c) { return c && c.index === index; });
  if (i >= 0) chapters[i] = chap;
  else {
    chapters.push(chap);
    chapters.sort(function (a, b) { return a.index - b.index; });
  }
  ctx.projects.update(project.id, { chapters: chapters });
  try {
    if (ctx.emit) ctx.emit('novel:chapterSaved', { projectId: project.id, chapterIndex: index, title: title, words: countWords(content) });
  } catch (e) { /* 事件通知不应影响保存结果 */ }
  if (typeof h === 'function') h({ step: 1, text: '已保存第 ' + index + ' 章《' + title + '》：' + countWords(content) + ' 字' });
  return { ok: true, projectId: project.id, chapterIndex: index, title: title, words: countWords(content), savedAt: now };
}

async function runPolish(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const index = Number(p.chapterIndex);
  const cur = chapterByIndex(project, index);
  if (!cur || !cur.content) throw new Error('章节不存在或尚未写正文：' + index);
  const intensity = Math.max(1, Math.min(3, Number(p.intensity) || 1));
  const styleNotes = readStyleNotes(ctx);
  const levelText = intensity === 1
    ? '轻度：只修语病、错别字、标点与明显的网络口水词；不改句式、不改节奏、不改情节。'
    : intensity === 2
      ? '中度：在轻度基础上，拆分过长段落、优化措辞与节奏、让画面更具体；情节、结尾、人物关系不得改变。'
      : '较重：重新组织语言与段落，增强画面感与钩子；核心事件、结局与人物不得改变，不要新增情节。';
  const user = [
    '请润色下面这章小说正文，强度 ' + intensity + '。',
    '',
    '【作品】' + (project.meta && project.meta.title || '未命名') + '｜第' + index + '章：' + (cur.title || ''),
    '【润色要求】',
    levelText,
    '1. 保持视角、时态与人称不变；不得引入新人物或新情节。',
    '2. 结尾必须保留原钩子，不要写总结陈词。',
    styleLines(project, p.style, styleNotes),
    '3. 只输出润色后的正文，第一句和最后一句都是故事内容；禁止出现「第几章」「本章完」「字数」等字样，禁止输出任何说明。',
    '',
    '【原正文】',
    cur.content,
  ].join('\n');
  const text = sanitizeContent(await chat(ctx, user, h, '你是资深网文编辑，只输出润色后的小说正文，不加任何说明。')).trim();
  if (!text) throw new Error('润色结果为空');
  return {
    projectId: project.id,
    chapterIndex: index,
    title: cur.title,
    intensity: intensity,
    content: text,
    originalWords: countWords(cur.content),
    words: countWords(text),
    source: 'api',
  };
}

async function runRewrite(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const index = Number(p.chapterIndex);
  const cur = chapterByIndex(project, index);
  if (!cur || !cur.content) throw new Error('章节不存在或尚未写正文：' + index);
  if (!p.note || !String(p.note).trim()) throw new Error('缺少改写意见（note）');
  const styleNotes = readStyleNotes(ctx);
  const user = [
    '请按作者意见改写下面这章小说正文。',
    '',
    '【作品】' + (project.meta && project.meta.title || '未命名') + '｜第' + index + '章：' + (cur.title || ''),
    '【改写意见】' + String(p.note),
    '',
    '【改写要求】',
    '1. 保留核心事件与结尾钩子（除非改写意见明确要求改动）；保持视角、时态、人称不变。',
    '2. 按意见落实：人物动机、节奏、措辞、情节细节按意见调整。',
    styleLines(project, p.style, styleNotes),
    '3. 只输出改写后的正文，第一句和最后一句都是故事内容；禁止出现「第几章」「本章完」「字数」等字样，禁止输出任何说明。',
    '',
    '【原正文】',
    cur.content,
  ].join('\n');
  const text = sanitizeContent(await chat(ctx, user, h, '你是资深网文编辑，只输出改写后的小说正文，不加任何说明。')).trim();
  if (!text) throw new Error('改写结果为空');
  return {
    projectId: project.id,
    chapterIndex: index,
    title: cur.title,
    note: String(p.note),
    content: text,
    originalWords: countWords(cur.content),
    words: countWords(text),
    source: 'api',
  };
}

async function runCharacters(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const context = ctx.projects.context ? ctx.projects.context(project.id) : null;
  const styleNotes = readStyleNotes(ctx);
  const meta = project.meta || {};
  const user = [
    '请整理下面这部小说的角色卡。只输出严格 JSON。',
    '【现有设定】',
    '- 主角：' + (meta.protagonist && meta.protagonist.name ? meta.protagonist.name + '（' + (meta.protagonist.identity || '') + '，' + (meta.protagonist.personality || '') + '，目标：' + (meta.protagonist.goal || '') + '）' : '（未定）'),
    '- 配角：' + JSON.stringify(meta.supporting || []),
    '- 金手指：' + (meta.goldenFinger || '（未定）') + '｜世界观：' + (meta.worldview || '（未定）'),
    '【已写章节摘要】' + ((context && context.writtenSummaries || []).map(function (s) { return '第' + s.index + '章《' + s.title + '》：' + (s.summary || ''); }).join('\n') || '（无）'),
    '【大纲】' + ((project.outline || []).map(function (o) { return '第' + o.index + '章 ' + o.title + '：' + (o.goal || ''); }).join('\n') || '（无）'),
    styleLines(project, p.style, styleNotes),
    '',
    '输出 {"characters":[{"name":"姓名","role":"主角/配角/反派","identity":"身份","motivation":"核心动机","relationship":"与其他人物关系","verbalTic":"口癖/说话习惯","appearance":"外貌特征","arc":"人物弧光","chapters":[1,2]}]}。不要输出任何解释。'
  ].join('\n');
  let data;
  try { data = await chatJson(ctx, user, h); } catch (e) { data = {}; }
  return { projectId: project.id, characters: Array.isArray(data.characters) ? data.characters : [], source: 'api' };
}

async function runWorldview(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const context = ctx.projects.context ? ctx.projects.context(project.id) : null;
  const styleNotes = readStyleNotes(ctx);
  const meta = project.meta || {};
  const user = [
    '请整理下面这部小说的世界观/设定集。只输出严格 JSON。',
    '【现有设定】世界观：' + (meta.worldview || '（未定）') + '｜金手指：' + (meta.goldenFinger || '（未定）') + '｜题材：' + (meta.genre || ''),
    '- 主角：' + JSON.stringify(meta.protagonist || {}),
    '- 配角：' + JSON.stringify(meta.supporting || []),
    '【已写章节摘要】' + ((context && context.writtenSummaries || []).map(function (s) { return '第' + s.index + '章：' + (s.summary || ''); }).join('\n') || '（无）'),
    '【大纲】' + ((project.outline || []).map(function (o) { return '第' + o.index + '章 ' + o.title + '：' + (o.goal || ''); }).join('\n') || '（无）'),
    styleLines(project, p.style, styleNotes),
    '',
    '输出 {"worldview":[{"category":"世界观/金手指/势力/地理/规则/其他","name":"设定名","detail":"设定详情","sourceChapter":1}]}。不要输出任何解释。'
  ].join('\n');
  let data;
  try { data = await chatJson(ctx, user, h); } catch (e) { data = {}; }
  return { projectId: project.id, worldview: Array.isArray(data.worldview) ? data.worldview : [], source: 'api' };
}

async function runForeshadow(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const context = ctx.projects.context ? ctx.projects.context(project.id) : null;
  const styleNotes = readStyleNotes(ctx);
  const user = [
    '请检查下面这部小说的伏笔：列出已埋的伏笔、已回收与未回收项。只输出严格 JSON。',
    '【大纲】' + ((project.outline || []).map(function (o) { return '第' + o.index + '章 ' + o.title + '：' + (o.goal || '') + '｜钩子：' + (o.hook || ''); }).join('\n') || '（无）'),
    '【已写章节摘要】' + ((context && context.writtenSummaries || []).map(function (s) { return '第' + s.index + '章：' + (s.summary || ''); }).join('\n') || '（无）'),
    styleLines(project, p.style, styleNotes),
    '',
    '输出 {"planned":[{"chapter":1,"clue":"埋点内容","status":"active|recovered","recoveredChapter":3}],"unrecovered":[{"chapter":1,"clue":"未回收的伏笔"}],"suggestions":["可回收的建议"]}。status 根据已写章节摘要判断是否已回收。不要输出任何解释。'
  ].join('\n');
  let data;
  try { data = await chatJson(ctx, user, h); } catch (e) { data = {}; }
  return {
    projectId: project.id,
    planned: Array.isArray(data.planned) ? data.planned : [],
    unrecovered: Array.isArray(data.unrecovered) ? data.unrecovered : [],
    suggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
    source: 'api',
  };
}

/* ---------- novel:analyze —— 纯本地计算，不调模型 ---------- */

function dialogueCharCount(text) {
  const m = String(text).match(/[「“『][^」”』]{1,500}[」”』]/g) || [];
  return m.reduce(function (s, x) { return s + x.length; }, 0);
}

function repeatedSegments(text, len, minCount) {
  const clean = String(text).replace(/[\s，。！？；：、“”‘’「」『』《》（）【】、—…-]/g, '');
  const map = {};
  for (let i = 0; i + len <= clean.length; i++) {
    const g = clean.slice(i, i + len);
    map[g] = (map[g] || 0) + 1;
  }
  const out = [];
  for (const g of Object.keys(map)) {
    if (map[g] >= minCount) out.push({ segment: g, count: map[g] });
  }
  out.sort(function (a, b) { return b.count - a.count || b.segment.length - a.segment.length; });
  return out.slice(0, 10);
}

function detectPerson(text) {
  const t = String(text);
  const first = (t.match(/我/g) || []).length;
  const second = (t.match(/[你您]/g) || []).length;
  const third = (t.match(/[他她它]/g) || []).length;
  let label = '不明';
  if (first >= second && first >= third && first > 0) label = '第一人称';
  else if (second >= first && second >= third && second > 0) label = '第二人称';
  else if (third >= first && third >= second && third > 0) label = '第三人称';
  return { label: label, first: first, second: second, third: third };
}

function personMatchesStyle(label, perspective) {
  const p = String(perspective || '');
  if (label === '第一人称') return /第一|我|自述/.test(p);
  if (label === '第三人称') return /第三|他|她/.test(p);
  if (label === '第二人称') return /第二|你|您/.test(p);
  return true;
}

async function runAnalyze(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const chapters = (project.chapters || []).slice().sort(function (a, b) { return a.index - b.index; });
  const report = {
    projectId: project.id,
    bookTitle: (project.meta && project.meta.title) || '未命名作品',
    chapterCount: chapters.length,
    writtenCount: chapters.filter(function (c) { return c && c.content && c.content.length > 50; }).length,
    style: project.style || {},
    styleNotes: readStyleNotes(ctx) || '',
  };
  function analyzeChapter(c) {
    const content = String(c.content || '');
    const words = countWords(content);
    const paras = content.split(/\n+/).filter(function (l) { return l.trim().length > 0; }).length;
    const totalChars = content.replace(/\s/g, '').length;
    const dialogue = dialogueCharCount(content);
    const person = detectPerson(content);
    return {
      index: c.index,
      title: c.title || '',
      status: c.status || 'draft',
      words: words,
      paragraphs: paras,
      dialogueChars: dialogue,
      dialogueRatio: totalChars > 0 ? Math.round(dialogue / totalChars * 1000) / 10 : 0,
      person: person,
      personMatchesStyle: personMatchesStyle(person.label, project.style && project.style.perspective),
      repeated: repeatedSegments(content, 10, 3),
      issues: styleCheck(content).issues,
      head: truncate(content.slice(0, 80), 80),
      tail: truncate(content.slice(-80), 80),
    };
  }
  if (Number.isInteger(p.chapterIndex)) {
    const c = chapterByIndex(project, p.chapterIndex);
    if (!c) throw new Error('章节不存在：' + p.chapterIndex);
    report.chapterIndex = p.chapterIndex;
    report.chapter = analyzeChapter(c);
    return report;
  }
  const perChapter = chapters.map(analyzeChapter);
  const wordsList = perChapter.map(function (x) { return x.words; });
  const total = wordsList.reduce(function (s, x) { return s + x; }, 0);
  const avg = chapters.length ? total / chapters.length : 0;
  const flags = perChapter.filter(function (x) { return x.words > 0 && (x.words < avg * 0.5 || x.words > avg * 1.8); });
  const personLabels = perChapter.map(function (x) { return x.person.label; });
  var dominant = '不明';
  if (personLabels.length) {
    dominant = personLabels.slice().sort(function (a, b) {
      return personLabels.filter(function (x) { return x === b; }).length
        - personLabels.filter(function (x) { return x === a; }).length;
    }).pop() || '不明';
  }
  const outliers = perChapter.filter(function (x) { return x.person.label !== '不明' && x.person.label !== dominant; });
  const segChapters = {};
  perChapter.forEach(function (x) {
    x.repeated.forEach(function (r) {
      if (!segChapters[r.segment]) segChapters[r.segment] = [];
      segChapters[r.segment].push(x.index);
    });
  });
  var cross = [];
  for (var seg in segChapters) {
    var uniq = segChapters[seg].filter(function (v, i, arr) { return arr.indexOf(v) === i; });
    if (uniq.length >= 2) cross.push({ segment: seg, chapters: uniq });
  }
  cross.sort(function (a, b) { return b.chapters.length - a.chapters.length; });
  report.perChapter = perChapter;
  report.distribution = {
    total: total,
    avg: avg ? Math.round(avg) : 0,
    min: wordsList.length ? Math.min.apply(null, wordsList) : 0,
    max: wordsList.length ? Math.max.apply(null, wordsList) : 0,
  };
  report.pacing = {
    note: '字数偏离平均值 50%~180% 的章节可能影响节奏',
    flags: flags.map(function (x) { return { index: x.index, title: x.title, words: x.words }; }),
  };
  report.personConsistency = {
    dominant: dominant,
    style: project.style && project.style.perspective,
    matchesStyle: personMatchesStyle(dominant, project.style && project.style.perspective),
    outliers: outliers.map(function (x) { return { index: x.index, title: x.title, label: x.person.label }; }),
  };
  report.repeated = {
    within: perChapter.map(function (x) { return { index: x.index, segments: x.repeated.slice(0, 3) }; }),
    crossChapters: cross.slice(0, 10),
  };
  report.styleIssues = perChapter.map(function (x) {
    return { index: x.index, title: x.title, issues: x.issues };
  }).filter(function (x) { return x.issues.length > 0; });
  report.outlineCoverage = { planned: (project.outline || []).length, written: report.writtenCount };
  return report;
}

/* ---------- 剩余模型能力 ---------- */

async function runTitle(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const count = Math.max(1, Math.min(20, Number(p.count) || 5));
  const styleNotes = readStyleNotes(ctx);
  const meta = project.meta || {};
  const isBook = !meta.title;
  const context = ctx.projects.context ? ctx.projects.context(project.id) : null;
  const used = (project.chapters || []).map(function (c) { return c.title; }).filter(Boolean);
  const user = [
    isBook ? '请为下面这部小说想书名候选。' : '请为下面这部小说想接下来章节名候选。',
    '【作品方向】' + (project.direction || '（未提供）'),
    '【现有书名】' + (meta.title || '（未定）'),
    '【现有章节名】' + (used.length ? used.join('、') : '（无）'),
    '【大纲/章节目标】' + ((project.outline || []).slice(0, 12).map(function (o) {
      return '第' + o.index + '章《' + o.title + '》：' + (o.goal || '');
    }).join('；') || '（无）'),
    styleLines(project, p.style, styleNotes),
    '',
    '要求：只输出严格 JSON {"candidates":[{"title":"候选标题","reason":"一句话理由"}]}，数量 ' + count + ' 个；标题通顺、有钩子，避免生僻字；章节名控制在 30 字以内。不要输出任何解释。'
  ].join('\n');
  var data;
  try { data = await chatJson(ctx, user, h); } catch (e) { data = { candidates: [] }; }
  var candidates = Array.isArray(data.candidates) ? data.candidates : [];
  return {
    projectId: project.id,
    kind: isBook ? 'book' : 'chapter',
    candidates: candidates.slice(0, count),
    existingTitle: meta.title || '',
    source: 'api',
  };
}

async function runTags(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const platform = p.platform || 'fanqie';
  const styleNotes = readStyleNotes(ctx);
  const context = ctx.projects.context ? ctx.projects.context(project.id) : null;
  const meta = project.meta || {};
  const user = [
    '请为下面这部小说建议平台标签与简介（平台：' + platform + '）。',
    '【作品方向】' + (project.direction || '（未提供）'),
    '【现有设定】书名：' + (meta.title || '（未定）') + '｜题材：' + (meta.genre || '') + '｜基调：' + (meta.tone || ''),
    '- 主角：' + (meta.protagonist && meta.protagonist.name ? meta.protagonist.name + '（' + (meta.protagonist.identity || '') + '）' : '（未定）'),
    '- 金手指：' + (meta.goldenFinger || '（未定）') + '｜世界观：' + (meta.worldview || '（未定）'),
    '【已写章节摘要】' + ((context && context.writtenSummaries || []).map(function (s) { return '第' + s.index + '章《' + s.title + '》：' + (s.summary || ''); }).join('\n') || '（无）'),
    styleLines(project, p.style, styleNotes),
    '',
    '要求：只输出严格 JSON {"tags":["3-6个适合该平台的标签"],"synopsis":"150-220字简介，前三句制造冲突或悬念","reasons":["标签选取理由"]}；不写审核红线内容（血腥、色情、涉政、美化犯罪、真实品牌/真人）。不要输出任何解释。'
  ].join('\n');
  var data;
  try { data = await chatJson(ctx, user, h); } catch (e) { data = {}; }
  return {
    projectId: project.id,
    platform: platform,
    tags: Array.isArray(data.tags) ? data.tags : [],
    synopsis: String(data.synopsis || ''),
    reasons: Array.isArray(data.reasons) ? data.reasons : [],
    source: 'api',
  };
}

async function runSummary(ctx, p, h) {
  const project = getProject(ctx, p.projectId);
  const styleNotes = readStyleNotes(ctx);
  if (Number.isInteger(p.chapterIndex)) {
    const c = chapterByIndex(project, p.chapterIndex);
    if (!c || !c.content) throw new Error('章节不存在或尚未写正文：' + p.chapterIndex);
    const text = await chat(ctx,
      '请用不超过 ' + SUMMARY_MAX_CHARS + ' 字概括下面这章发生了什么（只写事件与结果，便于后文衔接）。\n章节：' + (c.title || '') + '\n正文：\n' + c.content.slice(0, 6000),
      h,
      '只输出摘要正文，不超过 ' + SUMMARY_MAX_CHARS + ' 字，不加任何说明。'
    );
    return { projectId: project.id, chapterIndex: p.chapterIndex, title: c.title || '', summary: text.trim(), source: 'api' };
  }
  const context = ctx.projects.context ? ctx.projects.context(project.id) : null;
  const material = ((context && context.writtenSummaries || []).map(function (s) { return '第' + s.index + '章《' + s.title + '》：' + (s.summary || ''); }).join('\n') || '（暂无已写章节）');
  const outline = ((project.outline || []).map(function (o) { return '第' + o.index + '章《' + o.title + '》：' + (o.goal || ''); }).join('\n') || '（无大纲）');
  const text = await chat(ctx,
    '请概括下面这部小说的全书内容，不超过 200 字，只写主线事件与结果。\n【已写章节摘要】\n' + material + '\n\n【大纲】\n' + outline,
    h,
    '只输出全书摘要正文，不超过 200 字，不加任何说明。'
  );
  return { projectId: project.id, summary: text.trim(), source: 'api' };
}

const P = {
  projectId: { type: 'string', description: '项目 id' },
  style: { type: 'object', description: '本次写作风格覆盖（可选）：perspective/tense/pacing/dialogueRatio/bannedWords/notes' },
  chapters: { type: 'number', description: '计划章节数（可选）' },
  chapterIndex: { type: 'number', description: '章节序号（从 1 开始，可选）；continue 中指目标章，缺省自动取下一章' },
  targetWords: { type: 'number', description: '目标字数，默认 3000，不设上限' },
  content: { type: 'string', description: '章节正文' },
  title: { type: 'string', description: '章节标题（可选）' },
  intensity: { type: 'number', description: '润色强度 1~3，默认 1' },
  note: { type: 'string', description: '改写意见' },
  count: { type: 'number', description: '候选数量，默认 5' },
  platform: { type: 'string', description: '平台：fanqie 或 qimao，默认 fanqie' },
};

function schema(properties, required) {
  return { type: 'object', properties: properties, required: required || ['projectId'], additionalProperties: true };
}

const NOVEL_TOOLS = [
  { id: 'novel:outline', group: GROUP, title: '全书大纲', desc: '生成/重构分卷+章节要点大纲，覆盖全书，不设人为章数上限', params: schema({ projectId: P.projectId, style: P.style, chapters: P.chapters }), danger: 'safe', tags: ['大纲', '规划'] },
  { id: 'novel:continue', group: GROUP, title: '续写下一章', desc: '按前文续写下一章草稿（自动带前 2~3 章结尾 + 本章开头）；chapterIndex 为目标章，缺省取下一章；仅返回正文与摘要，不写入库', params: schema({ projectId: P.projectId, chapterIndex: P.chapterIndex, targetWords: P.targetWords, style: P.style }), danger: 'safe', tags: ['续写', '草稿'] },
  { id: 'novel:saveChapter', group: GROUP, title: '保存章节', desc: '把草稿写回项目某章（写库，需用户审批）', params: schema({ projectId: P.projectId, chapterIndex: P.chapterIndex, content: P.content, title: P.title }, ['projectId', 'chapterIndex', 'content']), danger: 'approve', tags: ['写库', '章节'] },
  { id: 'novel:polish', group: GROUP, title: '章节润色', desc: '按强度润色指定章节，保持情节与人称不变', params: schema({ projectId: P.projectId, chapterIndex: P.chapterIndex, intensity: P.intensity }, ['projectId', 'chapterIndex']), danger: 'safe', tags: ['润色'] },
  { id: 'novel:rewrite', group: GROUP, title: '按意见改写', desc: '根据反馈意见改写指定章节', params: schema({ projectId: P.projectId, chapterIndex: P.chapterIndex, note: P.note }, ['projectId', 'chapterIndex', 'note']), danger: 'safe', tags: ['改写'] },
  { id: 'novel:characters', group: GROUP, title: '角色卡', desc: '抽取/整理角色卡：姓名、动机、关系、口癖', params: schema({ projectId: P.projectId }), danger: 'safe', tags: ['角色', '设定'] },
  { id: 'novel:worldview', group: GROUP, title: '世界观设定', desc: '整理世界观/设定集', params: schema({ projectId: P.projectId }), danger: 'safe', tags: ['设定', '世界观'] },
  { id: 'novel:foreshadow', group: GROUP, title: '伏笔检查', desc: '伏笔登记与回收检查：列出埋点与未回收项', params: schema({ projectId: P.projectId }), danger: 'safe', tags: ['伏笔', '分析'] },
  { id: 'novel:analyze', group: GROUP, title: '全书分析', desc: '结构、节奏、人称一致性、重复段落、章节字数分布（纯本地计算，不调模型）', params: schema({ projectId: P.projectId, chapterIndex: P.chapterIndex }), danger: 'safe', tags: ['分析', '本地'] },
  { id: 'novel:title', group: GROUP, title: '书名/章节名', desc: '生成书名或章节名候选', params: schema({ projectId: P.projectId, count: P.count }), danger: 'safe', tags: ['标题', '命名'] },
  { id: 'novel:tags', group: GROUP, title: '平台标签/简介', desc: '平台标签与简介建议', params: schema({ projectId: P.projectId, platform: P.platform }), danger: 'safe', tags: ['标签', '简介', '发布'] },
  { id: 'novel:summary', group: GROUP, title: '摘要', desc: '单章或全书摘要', params: schema({ projectId: P.projectId, chapterIndex: P.chapterIndex }), danger: 'safe', tags: ['摘要'] },
];

/**
 * 把内部函数包装成内核的 run(ctx, args, onEvent)。
 * 同时兼容历史调用 run(params, ctx)（如旧版 IPC 直接调用）。
 */
function wrap(fn) {
  return function run(a, b, c) {
    var ctx, params, onEvent = null;
    if (a && typeof a === 'object' && !Array.isArray(a) && (a.ai || a.projects || a.emit || a.on)) {
      ctx = a;
      params = isPlainObject(b) ? b : {};
      onEvent = typeof c === 'function' ? c : null;
    } else {
      params = isPlainObject(a) ? a : {};
      ctx = (b && typeof b === 'object' && !Array.isArray(b) && (b.ai || b.projects || b.emit || b.on)) ? b : {};
      onEvent = typeof c === 'function' ? c : (typeof b === 'function' ? b : null);
    }
    return Promise.resolve()
      .then(function () { return fn(ctx, params, onEvent); })
      .catch(function (e) {
        // 统一成带消息的 Error，供 kernel.call / IPC 包装层上报
        if (e instanceof Error) throw e;
        throw new Error(String(e));
      });
  };
}

function register(kernel) {
  if (!kernel || typeof kernel.register !== 'function') throw new Error('kernel.register 不可用');
  var defs = [
    { id: 'novel:outline', run: wrap(runOutline) },
    { id: 'novel:continue', run: wrap(runContinue) },
    { id: 'novel:saveChapter', run: wrap(runSaveChapter) },
    { id: 'novel:polish', run: wrap(runPolish) },
    { id: 'novel:rewrite', run: wrap(runRewrite) },
    { id: 'novel:characters', run: wrap(runCharacters) },
    { id: 'novel:worldview', run: wrap(runWorldview) },
    { id: 'novel:foreshadow', run: wrap(runForeshadow) },
    { id: 'novel:analyze', run: wrap(runAnalyze) },
    { id: 'novel:title', run: wrap(runTitle) },
    { id: 'novel:tags', run: wrap(runTags) },
    { id: 'novel:summary', run: wrap(runSummary) },
  ];
  defs.forEach(function (d) {
    var tool = NOVEL_TOOLS.find(function (t) { return t.id === d.id; });
    kernel.register({
      id: d.id,
      group: GROUP,
      title: tool.title,
      desc: tool.desc,
      params: tool.params,
      danger: tool.danger,
      tags: tool.tags,
      run: d.run,
    });
  });
  return { novelTools: NOVEL_TOOLS };
}

module.exports = { register: register, NOVEL_TOOLS: NOVEL_TOOLS };
