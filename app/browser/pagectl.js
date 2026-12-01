'use strict';
const { sleep } = require('../util/core.js');
const { typeHuman, typeShort } = require('./typing.js');

const PAGE_FIND = [
  'function nsFind(kind, cfgSel, extra) {',
  '  var ATTR = "data-ns-target";',
  '  Array.prototype.forEach.call(document.querySelectorAll("[" + ATTR + "]"), function (e) { e.removeAttribute(ATTR); });',
  '  function vis(el) {',
  '    var r = el.getBoundingClientRect();',
  '    if (r.width < 4 || r.height < 4) return false;',
  '    var st = getComputedStyle(el);',
  '    if (st.visibility === "hidden" || st.display === "none" || Number(st.opacity) === 0) return false;',
  '    if (r.bottom < -200 || r.top > (window.innerHeight + 400)) return false;',
  '    return true;',
  '  }',
  '  function meta(el) {',
  '    var ph = el.getAttribute("placeholder") || "";',
  '    var aria = el.getAttribute("aria-label") || "";',
  '    var name = el.getAttribute("name") || "";',
  '    var id = el.id || "";',
  '    var cls = el.className && el.className.toString ? el.className.toString() : "";',
  '    var lab = "";',
  '    if (el.id) { var l = document.querySelector("label[for=\\"" + el.id + "\\"]"); if (l) lab = l.textContent || ""; }',
  '    var p = el.closest("label"); if (!lab && p) lab = p.textContent || "";',
  '    var wrap = el.closest("[class*=item],[class*=field],[class*=form],[class*=input]");',
  '    var wrapText = wrap ? (wrap.textContent || "").slice(0, 40) : "";',
  '    return (ph + " " + aria + " " + name + " " + id + " " + cls + " " + lab + " " + wrapText).toLowerCase();',
  '  }',
  '  function area(el) { var r = el.getBoundingClientRect(); return r.width * r.height; }',
  '  function pick(kind, cfgSel) {',
  '    var i, el, list = [], sels;',
  '    if (cfgSel) { try { el = document.querySelector(cfgSel); if (el && vis(el)) return { el: el, why: "config:" + cfgSel }; } catch (e) {} }',
  '    var H = {',
  '      content: { sel: ["textarea", "[contenteditable=\\"\\"]", "[contenteditable=\\"true\\"]", ".ProseMirror", ".ql-editor", "[role=textbox]"], kw: ["正文", "内容", "章节内容", "小说内容"], need: ["正文", "内容"] },',
  '      chapterTitle: { sel: ["input[type=text]", "input:not([type])", "textarea"], kw: ["章节名", "章节标题", "章名", "标题", "章节"], need: ["标题", "章名"] },',
  '      bookName: { sel: ["input[type=text]", "input:not([type])"], kw: ["书名", "作品名", "作品名称", "小说名", "书本名称", "作品名字"], need: ["书名", "作品", "小说"] },',
  '      synopsis: { sel: ["textarea", "input[type=text]", "[contenteditable=\\"\\"]"], kw: ["简介", "介绍", "描述", "文案", "内容简介"], need: ["简介", "介绍", "描述"] },',
  '      protagonist: { sel: ["input[type=text]", "input:not([type])"], kw: ["主角", "主人公", "人物", "角色"], need: ["主角", "人物", "角色"] },',
  '      tags: { sel: ["input[type=text]", "input:not([type])"], kw: ["标签", "分类", "题材"], need: ["标签"] }',
  '    };',
  '    var h = H[kind];',
  '    if (!h) return null;',
  '    for (i = 0; i < h.sel.length; i++) {',
  '      var nodes = document.querySelectorAll(h.sel[i]);',
  '      for (var j = 0; j < nodes.length; j++) { if (vis(nodes[j])) list.push(nodes[j]); }',
  '    }',
  '    if (!list.length) return null;',
  '    var best = null, bestScore = -1;',
  '    for (i = 0; i < list.length; i++) {',
  '      el = list[i];',
  '      var m = meta(el);',
  '      var s = 0;',
  '      for (var k = 0; k < h.kw.length; k++) { if (m.indexOf(h.kw[k]) >= 0) { s += 40 - k * 4; break; } }',
  '      if (kind === "content") {',
  '        s += Math.min(60, area(el) / 4000);',
  '        if (el.tagName === "TEXTAREA") s += 25;',
  '        if (el.isContentEditable) s += 30;',
  '        if (el.getAttribute("data-placeholder") && (el.getAttribute("data-placeholder") || "").indexOf("正文") >= 0) s += 20;',
  '      } else {',
  '        s += Math.min(10, area(el) / 8000);',
  '      }',
  '      if (s > bestScore) { bestScore = s; best = el; }',
  '    }',
  '    if (!best) return null;',
  '    return { el: best, why: "heuristic score=" + bestScore };',
  '  }',
  '  function pickButton(kind, cfgSel) {',
  '    var TEXT = {',
  '      publishBtn: ["发布", "发布章节", "提交审核", "上架", "确认发布"],',
  '      saveBtn: ["保存草稿", "保存", "暂存"],',
  '      newChapterBtn: ["新建章节", "新增章节", "写新章节", "添加章节", "下一章", "继续写作"],',
  '      submitBook: ["创建作品", "保存", "下一步", "确定", "提交"]',
  '    };',
  '    var words = TEXT[kind] || [];',
  '    if (cfgSel) { try { var c = document.querySelector(cfgSel); if (c && vis(c)) return { el: c, why: "config:" + cfgSel }; } catch (e) {} }',
  '    var nodes = document.querySelectorAll("button, a, [role=button], .btn, span, div");',
  '    var best = null, bestScore = -1;',
  '    for (var i = 0; i < nodes.length; i++) {',
  '      var el = nodes[i];',
  '      if (!vis(el)) continue;',
  '      var t = (el.textContent || "").replace(/\\s/g, "");',
  '      if (!t || t.length > 12) continue;',
  '      var score = -1;',
  '      for (var w = 0; w < words.length; w++) {',
  '        if (t === words[w]) { score = 100 - w * 2; break; }',
  '        if (t.indexOf(words[w]) >= 0) { score = 60 - w * 2; break; }',
  '      }',
  '      if (score < 0) continue;',
  '      var tag = el.tagName.toLowerCase();',
  '      if (tag === "button" || tag === "a") score += 12;',
  '      if (el.hasAttribute("disabled")) score -= 50;',
  '      if (score > bestScore) { bestScore = score; best = el; }',
  '    }',
  '    if (!best) return null;',
  '    return { el: best, why: "button score=" + bestScore };',
  '  }',
  '  var r = (kind.indexOf("Btn") > 0 || kind === "submitBook") ? pickButton(kind, cfgSel) : pick(kind, cfgSel);',
  '  if (!r) return { ok: false, kind: kind };',
  '  r.el.setAttribute(ATTR, kind);',
  '  if (r.el.scrollIntoView) r.el.scrollIntoView({ block: "center", behavior: "instant" });',
  '  var rc = r.el.getBoundingClientRect();',
  '  var st = getComputedStyle(r.el);',
  '  return { ok: true, kind: kind, why: r.why, tag: r.el.tagName.toLowerCase(),',
  '    editable: !!r.el.isContentEditable, text: (r.el.textContent || "").slice(0, 24),',
  '    readOnly: !!r.el.readOnly, disabled: !!r.el.disabled,',
  '    pointerEvents: st.pointerEvents,',
  '    rect: { x: rc.left + rc.width / 2, y: rc.top + rc.height / 2, w: rc.width, h: rc.height } };',
  '}',
].join('\n');

function findExpr(kind, cfgSel) {
  return '(function(){ var nsFind = ' + PAGE_FIND + '; return nsFind(' + JSON.stringify(kind) + ',' + JSON.stringify(cfgSel || '') + '); })()';
}

async function locate(cdp, kind, cfgSel) {
  return cdp.eval(findExpr(kind, cfgSel));
}

async function waitLocate(cdp, kind, cfgSel, timeout) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < (timeout || 15000)) {
    try {
      last = await locate(cdp, kind, cfgSel);
      if (last && last.ok && last.rect && last.rect.w > 2) return last;
    } catch (e) { last = { ok: false, error: e.message }; }
    await sleep(300);
  }
  return last || { ok: false, kind: kind };
}

async function clickLocated(cdp, info) {
  if (!info || !info.ok || !info.rect) throw new Error('元素不可点击：' + (info && info.kind));
  await cdp.click(info.rect.x, info.rect.y);
  return true;
}

/** 聚焦目标并逐字输入 */
async function typeInto(cdp, kind, cfgSel, text, options, hooks) {
  const info = await waitLocate(cdp, kind, cfgSel, options && options.locateTimeout);
  if (!info || !info.ok) throw new Error('未找到输入区域：' + kind);
  if (info.readOnly || info.disabled) throw new Error('输入区域不可编辑：' + kind);
  await clickLocated(cdp, info);
  await sleep((options && options.focusDelayMs) || 260);
  if (options && options.clear) {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, modifiers: 2 });
    await sleep(80);
    await cdp.key('Backspace', 'Backspace', 8);
    await sleep(80);
  }
  const fn = (options && options.fast) ? typeShort : typeHuman;
  return fn(cdp, text, options, hooks);
}

async function clickButton(cdp, kind, cfgSel, timeout) {
  const info = await waitLocate(cdp, kind, cfgSel, timeout);
  if (!info || !info.ok) throw new Error('未找到按钮：' + kind);
  await clickLocated(cdp, info);
  return info;
}

/**
 * 按可见文字点击：很多站的「创建作品」是 div/span 写的假按钮，
 * 且没有稳定 id，这里按文案找最内层可点元素并点击。
 * @param {string[]} patterns 文案关键词（正则片段）
 * @returns {Promise<string>} 命中的文字（没找到返回空串）
 */
async function clickByText(cdp, patterns, opts) {
  opts = opts || {};
  const script = [
    '(function(pats, maxLen){',
    '  var re = new RegExp("(" + pats.join("|") + ")");',
    '  var nodes = document.querySelectorAll("button,a,[role=button],[class*=btn],[class*=create],[class*=add],li,span,div");',
    '  for (var i = 0; i < nodes.length; i++) {',
    '    var el = nodes[i];',
    '    var t = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim();',
    '    if (!t || t.length > maxLen) continue;',
    '    if (!re.test(t)) continue;',
    '    var r = el.getBoundingClientRect();',
    '    if (r.width < 8 || r.height < 8) continue;',
    '    var st = getComputedStyle(el);',
    '    if (st.visibility === "hidden" || st.display === "none" || Number(st.opacity) === 0) continue;',
    '    var child = null;',
    '    for (var k = 0; k < el.children.length; k++) {',
    '      var c = el.children[k];',
    '      var ct = (c.innerText || c.textContent || "").replace(/\\s+/g, " ").trim();',
    '      if (ct && ct.length <= maxLen && re.test(ct)) { child = c; break; }',
    '    }',
    '    if (child) continue;',
    '    try { el.scrollIntoView({ block: "center" }); } catch (e) {}',
    '    el.click();',
    '    return t;',
    '  }',
    '  return "";',
    '})(' + JSON.stringify(patterns || []) + ', ' + (opts.maxLen || 24) + ')',
  ].join(String.fromCharCode(10));
  return cdp.eval(script).catch(function () { return ''; });
}

async function textOf(cdp, sel) {
  return cdp.eval('(function(){ var e=document.querySelector(' + JSON.stringify(sel) + '); return e ? (e.innerText||e.textContent||"") : ""; })()');
}

/** 页面级等待：出现包含某段文字的节点 */
async function waitText(cdp, needle, timeout) {
  const expr = '(function(){ var t=document.body ? document.body.innerText : ""; return t.indexOf(' + JSON.stringify(needle) + ') >= 0; })()';
  return cdp.waitFor(expr, timeout || 15000, 300);
}

module.exports = { locate, waitLocate, clickLocated, typeInto, clickButton, clickByText, textOf, waitText, PAGE_FIND, findExpr };
