'use strict';
const { mulberry32, hashString, pick, truncate } = require('../util/core.js');

const NAMES = ['林亦', '陈朝', '苏晚', '顾行舟', '沈砚', '江离', '许砚青', '陆无咎', '叶知秋', '白珂'];
const PLACES = ['南城旧巷', '青石长街', '落霞坡', '无灯塔下', '码头仓库', '祖宅后院', '雨里的地铁口', '废弃厂房', '长明观', '第七号基地'];
const OBJECTS = ['半枚青铜铃', '一张泛黄的地契', '断成两截的佩剑', '贴着封条的日记本', '刻满纹路的玉牌', '染血的袖扣', '缺角的罗盘'];
const TITLES = ['破局', '夜行', '旧账', '暗涌', '借刀', '入局', '锋芒', '残局', '逆流', '薄刃', '低语', '回响'];
const MOODS = ['空气忽然安静下来', '风从缝里灌进来', '雨点砸在铁皮上', '远处传来一声闷响', '灯管闪了两下'];

const STOP = /(主角|女主|男主|故事|要求|风格|设定|希望|可以|一个|节奏|开头|结尾|反转|背景|本书|剧情)/;

const BAD_HEAD = /^(被|把|将|让|给|对|从|在|向|与|和|一个|一张|一本|这是|那是|以及|因为|所以|但是|还有)/;

function coreWord(direction) {
  const raw = String(direction || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, ' ').split(/\s+/).filter(s => s.length >= 2);
  const GENRE_WORDS = /^(都市异能|玄幻仙侠|悬疑灵异|科幻末世|历史军事|游戏竞技|言情甜宠|古言宅斗|都市|玄幻|仙侠|悬疑|灵异|科幻|末世|历史|军事|竞技|言情|甜宠|宅斗|综合素材)$/;
  const cands = raw
    .filter(t => !STOP.test(t) && !BAD_HEAD.test(t) && !GENRE_WORDS.test(t) && t.length <= 5)
    .map(t => t.replace(/[的了是在和与及]/g, ''))
    .filter(t => t.length >= 2);
  if (!cands.length) return '';
  cands.sort((a, b) => {
    const sa = a.length === 4 ? 3 : (a.length === 3 ? 2 : 1);
    const sb = b.length === 4 ? 3 : (b.length === 3 ? 2 : 1);
    return sb - sa;
  });
  return cands[0].slice(0, 4);
}

function makeBook(opts) {
  opts = opts || {};
  const direction = opts.direction || '';
  const genre = opts.genre || '都市异能';
  const rng = mulberry32(hashString(direction + genre));
  const name = pick(rng, NAMES);
  const core = coreWord(direction);
  const bank = ['长夜将明', '旧案重启', '第七号病房', '无人认领的名字', '雨落第十九层', '灰烬之上', '无名之刃', '末班地铁'];
  const title = core ? pick(rng, [
    core + '之上',
    '我在' + core + '里' + pick(rng, ['执刀', '点灯', '翻盘']),
    '重启' + core,
    core + '纪元',
    '从' + core + '开始' + pick(rng, ['登顶', '改命', '发家']),
    core + '有把刀',
  ]) : pick(rng, bank);
  const protagonist = {
    name: name,
    identity: pick(rng, ['被逐出家门的旁支子弟', '隐姓埋名的旧案遗孤', '刚入职的底层职员', '背负债务的落魄拳手', '被停职的年轻医生']),
    personality: pick(rng, ['冷静、护短、记仇', '表面懒散，内里极准', '克制、狠辣、重承诺']),
    goal: pick(rng, ['拿回被夺走的一切', '查清当年的真相', '把名字重新写回族谱']),
  };
  const golden = pick(rng, ['能听见他人心声的三秒延迟', '死后回到事发前一刻的残响', '识海里一座不断重播的旧宅', '看见别人“命运漏洞”的能力']);
  const synopsis = name + '原本只想安稳活下去，' + protagonist.identity + '的身份却让他无路可退。当' + golden + '出现，他决定不再退让——' + protagonist.goal + '，并且让所有看轻他的人，亲眼看着。';
  const outline = [];
  const total = Math.max(1, Math.min(200, opts.count || 12));
  for (let i = 1; i <= total; i++) {
    outline.push({
      index: i,
      title: '第' + i + '章 ' + pick(rng, TITLES),
      goal: pick(rng, ['引出核心矛盾', '建立对手', '展示金手指代价', '换取第一个筹码', '揭开一层旧案']),
      conflict: pick(rng, ['当众被质疑', '交易被截胡', '旧识反目', '规则被人临时改写']),
      twist: pick(rng, ['对手背后另有其人', '金手指这次没有生效', '真正的证物在' + name + '手里']),
      hook: pick(rng, ['门外传来第三个人的脚步声', '手机屏幕亮起一条陌生短信', '那枚' + pick(rng, OBJECTS) + '自己动了']),
    });
  }
  return {
    title: title, genre: genre, subGenre: pick(rng, ['逆袭', '复仇', '群像']),
    tags: [genre, pick(rng, ['爽文', '强情节', '单女主', '双强']), pick(rng, ['打脸', '升级', '悬念'])],
    synopsis: synopsis, protagonist: protagonist,
    supporting: [
      { name: pick(rng, NAMES), role: '对手', trait: '笑面虎，出手极稳' },
      { name: pick(rng, NAMES), role: '盟友', trait: '嘴硬心软，情报灵通' },
    ],
    goldenFinger: golden,
    worldview: pick(rng, ['现代都市表皮之下，藏着一套以“名”为凭的旧秩序', '灵气复苏十年后的沿海城市，规则由少数人书写']),
    tone: pick(rng, ['冷峻克制，节奏紧凑', '爽利直接，留白见锋']),
    style: { perspective: '第三人称限知', pacing: '快节奏', dialogueRatio: 0.38 },
    outline: outline,
  };
}

function buildLines(rng, state) {
  const p = state.name, e = state.enemy, o = pick(rng, OBJECTS), place = pick(rng, PLACES);
  return [
    MOODS[Math.floor(rng() * MOODS.length)] + '。' + p + '把手按在' + o + '上，指节泛白。',
    p + '没有立刻回答。他先看了一眼' + place + '的方向，像是在确认什么。',
    '事情比想象中要麻烦。对方显然准备过，连' + o + '出现的时间都算准了。',
    p + '把呼吸放缓，一寸一寸压住心里那点火。他很清楚，现在动手只会正中对方下怀。',
    '门口的人换了一茬，脚步声却还是同一个节奏。' + p + '数到第七下，才慢慢站起身。',
    '窗外的光把影子拉得很长。' + p + '忽然想起很多年前，也是这样一个下午，他被人从台阶上推下去。',
    e + '在对面坐下，手指在桌面上敲了两下，节奏很轻，却像敲在人心上。',
    '那一瞬间，' + place + '安静得能听见铁皮被风顶起的声音。',
    p + '看见了对方眼底一闪而过的东西——不是恐惧，是权衡。',
    '他没有退。' + o + '在掌心发热，一种熟悉的、几乎要被遗忘的震颤顺着腕骨爬上来。',
    '局面被硬生生撕开一道口子。' + p + '抓住那道口子，往前走了一步。',
    '有人低声说了句什么，随即被另一道目光压了回去。',
    p + '忽然笑了一下，那笑意很浅，却让旁人的话全咽了回去。',
    '“你想清楚了？”有人问。' + p + '没答，只是把' + o + '放回口袋。',
    '楼下的车灯一盏盏亮起来，像有人在黑暗里点了一排火。',
    p + '知道，今晚之后，有些账就要重新算了。',
  ];
}

function makeChapter(opts) {
  opts = opts || {};
  const book = opts.book || {};
  const index = opts.index || 1;
  const targetWords = opts.targetWords || 2600;
  const outlineItem = opts.outlineItem;
  const rng = mulberry32(hashString((book.title || '') + index));
  const state = {
    name: (book.protagonist && book.protagonist.name) || '林亦',
    enemy: (book.supporting && book.supporting[0] && book.supporting[0].name) || '顾行舟',
  };
  const title = (outlineItem && outlineItem.title) || ('第' + index + '章 ' + pick(rng, TITLES));
  const paras = [];
  paras.push(pick(rng, MOODS) + '。' + state.name + '停在' + pick(rng, PLACES) + '门口，手里还捏着' + pick(rng, OBJECTS) + '，指腹被磨得发烫。');
  paras.push('他没有急着开口。有些话说出口就是刀，收回来却是把柄。');
  paras.push('事情到了这一步，退让只会让对方更确信——' + state.name + '已经没有牌了。');

  const dialogue = [
    '“你确定要这么做？”对面的人压低声音，“这条路走出去，就没有回头的余地了。”',
    '“' + state.name + '，你比我想的要难缠。”' + state.enemy + '笑了一下，笑意却没到眼底。',
    '“我给过你机会。”' + state.name + '把东西放在桌上，声音很轻，“现在轮到我说条件。”',
    '“不可能。”' + state.enemy + '摇头，“你知道那意味着什么。”',
    '“意味着从今天起，你们都得听我说话。”' + state.name + '抬眼。',
    '“有意思。”' + state.enemy + '往后靠进椅背，“那就看看，你能撑到第几步。”',
    '“别急着走。”' + state.name + '伸手拦住他，“账还没算完。”',
    '“你到底是谁？”' + state.enemy + '的呼吸乱了半拍。',
  ];
  const replies = [
    '“你算错了。”' + state.name + '说。',
    '“试试看。”' + state.enemy + '没动。',
    '没有人接话。这种沉默本身就是回答。',
    state.name + '笑了一声，那笑意很浅，却让整个屋子的人都安静了。',
    '“话别说满。”' + state.name + '把杯子放回原处，“我从不做没有把握的事。”',
  ];
  const hooks = [
    '门外忽然传来第三个人的脚步声',
    '手机屏幕亮起一条陌生短信',
    '桌上的' + pick(rng, OBJECTS) + '自己动了一下',
    '有人在他背后轻轻叫了一声那个早该被忘掉的名字',
  ];

  const pool = buildLines(rng, state);
  const used = new Set();
  const nextLine = () => {
    if (used.size >= pool.length) used.clear();
    let guard = 0;
    while (guard++ < 40) {
      const i = Math.floor(rng() * pool.length);
      if (!used.has(i)) { used.add(i); return pool[i]; }
    }
    return pool[0];
  };

  let chars = paras.join('').replace(/\s/g, '').length;
  let beat = 0;
  while (chars < targetWords && paras.length < 160) {
    beat++;
    const r = rng();
    let block = '';
    if (r < 0.3) {
      block = pick(rng, dialogue) + '\n\n' + pick(rng, replies);
    } else if (r < 0.82) {
      block = nextLine() + (rng() < 0.35 ? '　' + nextLine() : '');
    } else {
      const hook = (outlineItem && outlineItem.hook) || pick(rng, hooks);
      block = (index < 3 ? '他还不知道，' : '就在所有人以为局面已定的时候，') + hook + '。';
    }
    const parts = block.split('\n\n');
    for (let i = 0; i < parts.length; i++) {
      paras.push(parts[i]);
      chars += parts[i].replace(/\s/g, '').length;
    }
  }
  paras.push(pick(rng, [
    state.name + '把东西收进内袋，转身走进雨里。',
    '“明天见。”他说。没有人知道他指的是谁。',
    '灯灭了。' + pick(rng, PLACES) + '只剩风在响。',
  ]));
  const content = paras.map(function (p) { return '　　' + p; }).join('\n\n');
  const words = content.replace(/\s/g, '').length;
  return {
    title: title,
    content: content,
    summary: truncate((outlineItem && (outlineItem.goal + '：' + outlineItem.conflict)) || content.replace(/　　/g, ''), 90),
    words: words,
  };
}

function analyzeMaterial(p) {
  p = p || {};
  const { classify } = require('../store/training.js');
  const cls = classify(p.sample || '');
  const len = String(p.sample || '').length;
  return {
    category: cls.genre !== '综合素材' ? cls.genre : (p.category || '综合素材'),
    tags: cls.tags,
    summary: '（离线引擎）' + (cls.genre !== '综合素材' ? cls.genre : '综合') + '素材，' + (len > 3000 ? '长篇铺陈' : '短篇片段') + '，可复用为环境描写与对话样本。',
    techniques: ['场景先声夺人', '对话推进矛盾', '结尾留钩子'],
    engine: 'offline',
  };
}

module.exports = { makeBook: makeBook, makeChapter: makeChapter, analyzeMaterial: analyzeMaterial };
