'use strict';
// 拟人化鼠标：分步移动 + 轻微抖动，避免「瞬移点击」被风控识别（番茄/字节系站点带 secsdk、bdms、TTGCaptcha）。
const { sleep } = require('../util/core.js');

function ease(t) {
  return t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
}

/**
 * 从当前位置（或页面中心）移动到 (x,y) 后点击。
 * @param {object} wc webContents
 * @param {number} x 目标 CSS 坐标
 * @param {number} y
 * @param {object} opts { steps, jitter, from }
 */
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

/** 判断当前页是否有反爬/验证挑战（滑块、验证码、安全验证弹窗） */
const CHALLENGE_SELECTORS = [
  'iframe[src*=captcha]',
  '[id*=captcha]',
  '[class*=captcha]',
  '[class*=Captcha]',
  '[class*=slider]',
  '[class*=verify]',
];

const CHALLENGE_FN = "(function (sels) {\n  var KEYWORDS = ['安全验证', '拖动滑块', '请完成验证', '滑块验证', '人机验证', '验证码', '点击完成验证'];\n  var hit = [];\n  for (var i = 0; i < sels.length; i++) {\n    try {\n      var el = document.querySelector(sels[i]);\n      if (el) { var r = el.getBoundingClientRect(); if (r.width > 20 && r.height > 20) { hit.push(sels[i]); } }\n    } catch (e) {}\n  }\n  var txt = document.body ? document.body.innerText : '';\n  for (var k = 0; k < KEYWORDS.length; k++) {\n    if (txt.indexOf(KEYWORDS[k]) >= 0) { hit.push(KEYWORDS[k]); break; }\n  }\n  return hit;\n})";

function challengeScript() {
  return '(' + CHALLENGE_FN + ')(' + JSON.stringify(CHALLENGE_SELECTORS) + ')';
}

async function hasChallenge(wc) {
  const hit = await wc.executeJavaScript(challengeScript()).catch(function () { return []; });
  return Array.isArray(hit) ? hit : [];
}

module.exports = { humanClick: humanClick, hasChallenge: hasChallenge, challengeScript: challengeScript, ease: ease };
