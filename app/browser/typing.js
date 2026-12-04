'use strict';
const { sleep } = require('../util/core.js');

const PUNCT = new Set(['，', '。', '、', '；', '：', '！', '？', '…', '—', '”', '）', '》']);

/** 依据文本构造拟真的击键节奏表 */
function buildSchedule(text, opt) {
  opt = opt || {};
  const base = opt.baseDelayMs === undefined ? 46 : opt.baseDelayMs;
  const jitter = opt.jitterMs === undefined ? 34 : opt.jitterMs;
  const punct = opt.punctuationPauseMs === undefined ? 210 : opt.punctuationPauseMs;
  const paraPause = opt.paragraphPauseMs === undefined ? 620 : opt.paragraphPauseMs;
  const burstEvery = opt.burstEvery || 90;
  const burstPause = opt.burstPauseMs || 900;
  const out = [];
  let acc = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    let d = base + Math.random() * jitter;
    if (ch === '\n') d = paraPause + Math.random() * 240;
    else if (PUNCT.has(ch)) d = punct + Math.random() * 180;
    else if (i % 7 === 0) d *= 1.35;
    if (i > 0 && i % burstEvery === 0) d += burstPause + Math.random() * 700;
    out.push(Math.round(d));
    acc += d;
  }
  return { delays: out, totalMs: acc };
}

/**
 * 逐字输入：使用 CDP 的真实编辑命令（会触发 input / beforeinput 事件），
 * 模拟真人作者的击键节奏、停顿、偶发错字与回删。
 */
async function typeHuman(cdp, text, options, hooks) {
  options = options || {};
  hooks = hooks || {};
  const opt = Object.assign({
    baseDelayMs: 46, jitterMs: 34, punctuationPauseMs: 210, paragraphPauseMs: 620,
    mistakeRate: 0.012, burstEvery: 90, burstPauseMs: 900, speed: 1,
  }, options);
  const schedule = buildSchedule(text, opt);
  const delays = schedule.delays;
  const chars = Array.from(text);
  const total = chars.length;
  let typed = 0;
  const wrongPool = '的一是了我不人在他有这个上们来到时大地为子中你说生国年着就那和要她出也得里后自以会家可下而过天去能对小多然于心学么之都好看起发当没成只如事把还用第样道想作种开美总从无情己面最女但现前些所同日手又行意动';

  const refocusEvery = opt.refocusEvery === undefined ? 60 : opt.refocusEvery;
  for (let i = 0; i < chars.length; i++) {
    if (hooks.isAborted && hooks.isAborted()) return { typed: typed, aborted: true };
    // 编辑器（React/ProseMirror）长文输入时会重渲染并丢失焦点，
    // 定期把焦点和光标恢复到末尾，否则后续字符全部写不进去。
    if (opt.refocus && refocusEvery > 0 && i > 0 && i % refocusEvery === 0) {
      try { await opt.refocus(); } catch (e) {}
    }
    const ch = chars[i];
    const d = Math.max(1, Math.round((delays[i] || 40) / (opt.speed || 1)));

    if (opt.mistakeRate > 0 && /[\u4e00-\u9fa5]/.test(ch) && Math.random() < opt.mistakeRate) {
      const wrong = wrongPool[Math.floor(Math.random() * wrongPool.length)];
      await cdp.insertText(wrong);
      await sleep(120 + Math.random() * 160);
      await cdp.key('Backspace', 'Backspace', 8);
      await sleep(90 + Math.random() * 90);
    }

    if (ch === '\n') {
      // 注意：keyDown 里不要带 text:'\r'。带了等于「按键 + 插入换行」，
      // ProseMirror 自己也会处理 Enter，结果一段变两段（多余空段的元凶）。
      await cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13,
      });
      await sleep(30);
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 });
    } else {
      await cdp.insertText(ch);
    }
    typed++;
    if (hooks.onProgress && (typed % 20 === 0 || typed === total)) {
      hooks.onProgress({ typed: typed, total: total, percent: Math.round((typed / total) * 100) });
    }
    await sleep(d);
  }
  return { typed: typed, aborted: false };
}

/** 短文本快速输入（书名、章节名等） */
async function typeShort(cdp, text, hooks) {
  hooks = hooks || {};
  let out = '';
  for (const ch of Array.from(String(text))) {
    if (hooks.isAborted && hooks.isAborted()) break;
    await cdp.insertText(ch);
    out += ch;
    await sleep(30 + Math.random() * 45);
  }
  return out;
}

module.exports = { typeHuman: typeHuman, typeShort: typeShort, buildSchedule: buildSchedule, PUNCT: PUNCT };
