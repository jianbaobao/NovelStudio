'use strict';

/**
 * 随机抽卡：给「方向与思路」抽一组题材 / 主角身份 / 钩子 / 主线冲突 / 语气。
 * 目的是让每轮生成的设定不一样，避免一本书写下来同一个味儿。
 * 纯数据 + 纯函数，方便单测。
 */
const POOLS = {
  genre: [
    '都市异能', '悬疑推理', '灵异惊悚', '科幻末日', '古代权谋',
    '武侠江湖', '赛博朋克', '民俗诡谈', '校园怪谈', '刑侦纪实',
    '废土求生', '无限流', '克苏鲁小镇', '江湖骗术', '都市怪谈',
  ],
  role: [
    '殡葬公司老板', '法医助理', '夜班出租车司机', '二手书店店主', '社区调解员',
    '数据恢复工程师', '退役消防员', '电台午夜主播', '典当行学徒', '私人侦探',
    '殡仪馆化妆师', '外卖骑手', '旧城改造评估员', '野生动物救助员', '代驾司机',
  ],
  hook: [
    '每具尸体都留一条没发出去的短信',
    '收到的每一封信都写着明天的新闻',
    '客户要求把自己写进遗嘱',
    '每晚十二点都会接到自己打来的电话',
    '镜子里的那个人比现实慢半拍',
    '一场雨之后所有人都忘了同一个人',
    '监控里出现了一个不该存在的自己',
    '所有死者生前都点过同一家外卖',
    '楼道里的声控灯只对一个人亮',
    '旧手机里存着还没发生的照片',
  ],
  conflict: [
    '查案查到自己的名字',
    '帮人善后却成了头号嫌疑',
    '真相每翻一次就少一个证人',
    '越接近答案越像在替凶手做事',
    '所有证据都指向七年前那场火',
    '要救的人正是要抓的人',
    '亲人的死被写进了别人的剧本',
    '每揭开一层就多一个必须保密的人',
  ],
  tone: [
    '冷硬克制，短句为主',
    '市井口语，带点黑色幽默',
    '冷静推理，少用形容词',
    '压抑潮湿，雨夜氛围',
    '平实白描，靠对话推进',
  ],
};

const FIELDS = ['genre', 'role', 'hook', 'conflict', 'tone'];

function pick(list, rnd) {
  const r = typeof rnd === 'function' ? rnd() : Math.random();
  const i = Math.min(list.length - 1, Math.max(0, Math.floor(r * list.length)));
  return list[i];
}

/** 抽一次；传 prevKey 时避免和上一次抽到完全一样 */
function draw(prevKey, rnd) {
  let out = null;
  for (let attempt = 0; attempt < 8; attempt++) {
    out = {
      genre: pick(POOLS.genre, rnd),
      role: pick(POOLS.role, rnd),
      hook: pick(POOLS.hook, rnd),
      conflict: pick(POOLS.conflict, rnd),
      tone: pick(POOLS.tone, rnd),
    };
    out.key = [out.genre, out.role, out.hook, out.conflict, out.tone].join('|');
    if (!prevKey || out.key !== prevKey) break;
  }
  out.text = format(out);
  return out;
}

/** 变成一句能直接塞进「方向与思路」的话 */
function format(d) {
  if (!d) return '';
  return d.genre + ' · ' + d.role + ' · ' + d.hook + ' · ' + d.conflict + ' · ' + d.tone;
}

function isComplete(d) {
  if (!d) return false;
  return FIELDS.every(function (k) { return typeof d[k] === 'string' && d[k].length > 0; });
}

module.exports = { POOLS, FIELDS, draw: draw, format: format, isComplete: isComplete };
