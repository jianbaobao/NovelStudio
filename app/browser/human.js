'use strict';
// 拟人化鼠标 + 反爬验证识别。
// 番茄这类站点带 secsdk / bdms / TTGCaptcha，脚本瞬移点击极易被判机器人，
// 这里把移动拆成多段缓动并加入随机抖动与停顿。
const { sleep } = require('../util/core.js');

function ease(t) {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}

/** 从当前位置移动到 (x,y) 后点击（真实鼠标事件） */
async function humanClick(wc, x, y, opts) {
  opts = opts || {};
  const steps = Math.max(6, Math.min(30, opts.steps || 14));
  const jitter = opts.jitter === undefined ? 1.6 : opts.jitter;
  const from = opts.from || { x: Math.round(x * 0.6), y: Math.round(y * 0.7) };
  for (let i = 1; i <= steps; i++) {
    const t = ease(i / steps);
    const mx = Math.round(from.x + (x - from.x) * t + (Math.random() - 0.5) * jitter);
    const my = Math.round(from.y + (y - from.y) * t + (Math.random() - 0.5) * jitter);
    wc.sendInputEvent({ type: 'mouseMove', x: mx, y: my });
    await sleep(8 + Math.random() * 14);
  }
  wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  await sleep(40 + Math.random() * 60);
  wc.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
  await sleep(45 + Math.random() * 55);
  wc.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 });
}

// 只认「可见、够大」的验证容器，避免页面上普通的「验证码」字样造成误判（之前会白等 3 分钟）
// 只认「验证类」容器：早期用过 [class*=slider]，结果把页面上的滚动条/轮播 slider 也当成验证，
// 白等 2 分钟。这里改成具体厂商/类型的标记。
const CHALLENGE_SELECTORS = [
  '[id*=captcha]',
  '[class*=captcha]',
  '[class*=Captcha]',
  '[id*=tcaptcha]',
  '[class*=tcaptcha]',
  '[class*=secsdk]',
  '[class*=verify-box]',
  '[class*=slide-verify]',
  '[class*=slider-verify]',
  '[class*=nc_1_wrapper]',
  '[class*=geetest]',
  '[class*=yidun]',
];

const CHALLENGE_FN = "(function (sels) {\n  var KEYWORDS = ['安全验证', '拖动滑块', '请完成验证', '滑块验证', '人机验证', '点击完成验证', '验证身份'];\n  function visible(el) {\n    if (!el) return false;\n    var r = el.getBoundingClientRect();\n    if (r.width < 120 || r.height < 40) return false;\n    var st = getComputedStyle(el);\n    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) return false;\n    var vw = window.innerWidth || 1200, vh = window.innerHeight || 800;\n    if (r.bottom <= 0 || r.right <= 0 || r.top >= vh || r.left >= vw) return false;\n    var cx = r.left + r.width / 2, cy = r.top + r.height / 2;\n    if (cx < 0 || cy < 0 || cx > vw || cy > vh) return false;\n    return true;\n  }\n  function hasKeyword(text) {\n    var t = String(text || '');\n    for (var i = 0; i < KEYWORDS.length; i++) { if (t.indexOf(KEYWORDS[i]) >= 0) return KEYWORDS[i]; }\n    return '';\n  }\n  var hit = [];\n  for (var i = 0; i < sels.length; i++) {\n    var nodes = [];\n    try { nodes = document.querySelectorAll(sels[i]); } catch (e) { nodes = []; }\n    for (var j = 0; j < nodes.length && j < 8; j++) {\n      if (visible(nodes[j])) { hit.push(sels[i]); break; }\n    }\n  }\n  var overlays = document.querySelectorAll('[role=dialog],[class*=modal],[class*=Modal],[class*=dialog],[class*=Dialog],[class*=overlay],[class*=Overlay]');\n  for (var k = 0; k < overlays.length && k < 12; k++) {\n    var ov = overlays[k];\n    if (!visible(ov)) continue;\n    var kw = hasKeyword(ov.innerText || ov.textContent || '');\n    if (kw) { hit.push('弹层:' + kw); break; }\n  }\n  var iframes = document.querySelectorAll('iframe');\n  for (var m = 0; m < iframes.length && m < 12; m++) {\n    var src = String(iframes[m].getAttribute('src') || '');\n    if (/captcha|verify|secsdk|tcaptcha|slider/i.test(src) && visible(iframes[m])) { hit.push('iframe:' + src.slice(0, 40)); break; }\n  }\n  return hit;\n})";

function challengeScript() {
  return '(' + CHALLENGE_FN + ')(' + JSON.stringify(CHALLENGE_SELECTORS) + ')';
}

/** 返回命中的验证特征（空数组表示没有验证）；限时 8 秒，绝不卡住流程 */
async function hasChallenge(wc, timeoutMs) {
  const limit = timeoutMs || 8000;
  let timer = null;
  const guard = new Promise(function (resolve) { timer = setTimeout(function () { resolve([]); }, limit); });
  const probe = wc.executeJavaScript(challengeScript()).catch(function () { return []; });
  const hit = await Promise.race([probe, guard]);
  if (timer) clearTimeout(timer);
  return Array.isArray(hit) ? hit : [];
}

/** 把鼠标移到目标位置（只移动、不点击），用于悬停展开菜单 */
async function humanHover(wc, x, y) {
  const steps = 10;
  for (let i = 1; i <= steps; i++) {
    const t = ease(i / steps);
    wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x * t), y: Math.round(y * t) });
    await sleep(10 + Math.random() * 12);
  }
  wc.sendInputEvent({ type: 'mouseMove', x: Math.round(x), y: Math.round(y) });
  await sleep(120);
}

module.exports = { humanClick, humanHover, hasChallenge, challengeScript, ease };
