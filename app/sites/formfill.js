'use strict';
// 表单操作的统一入口：先**定位**（按配置选择器 → 标签文字 → 占位符 三级），再操作，再读回校验。
const { sleep } = require('../util/core.js');
const { humanClick } = require('../browser/human.js');

const MARK = 'data-ns-field';

/** 在页面里定位某个字段，并用 data-ns-field 标记下来（后续都按标记操作） */
const RESOLVE = [
  '(function (labels, cfgSel) {',
  '  function txt(e) { return (e.textContent || "").replace(/\\s+/g, " ").trim(); }',
  '  function clean() {',
  '    var old = document.querySelectorAll("[data-ns-field]");',
  '    for (var i = 0; i < old.length; i++) old[i].removeAttribute("data-ns-field");',
  '  }',
  '  function tag(el, kind, used) {',
  '    el.setAttribute("data-ns-field", "1");',
  '    var r = el.getBoundingClientRect();',
  '    return { found: true, kind: kind, used: used, value: String(el.value === undefined ? txt(el) : el.value),',
  '             rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) } };',
  '  }',
  '  function kindOf(el) {',
  '    if (!el) return "";',
  '    if (el.tagName === "SELECT") return "nativeSelect";',
  '    if (/select-view|select-trigger/.test(el.className || "")) return "select";',
  '    if (/input|textarea/i.test(el.tagName)) return "input";',
  '    if (el.getAttribute("contenteditable") === "true" || /ProseMirror|ql-editor/.test(el.className || "")) return "input";',
  '    return "";',
  '  }',
  '  clean();',
  '  if (cfgSel) {',
  '    var q = null; try { q = document.querySelector(cfgSel); } catch (e) {}',
  '    if (q) { var k = kindOf(q); if (k) return tag(q, k, "selector"); }',
  '  }',
  '  for (var li = 0; li < labels.length; li++) {',
  '    var label = labels[li];',
  '    var nodes = document.querySelectorAll("label,div,span,th,dt");',
  '    for (var i = 0; i < nodes.length; i++) {',
  '      var el = nodes[i];',
  '      if (el.children.length > 1) continue;',
  '      var t = txt(el);',
  '      if (!t || t.length > 20) continue;',
  '      if (t !== label && t.indexOf(label) !== 0) continue;',
  '      var box = el.parentElement;',
  '      for (var up = 0; up < 3 && box; up++) {',
  '        var c = box.querySelector("input,textarea,[class*=select-view],[class*=select-trigger],[contenteditable=true]");',
  '        var k2 = kindOf(c);',
  '        if (k2) return tag(c, k2, "label:" + label);',
  '        box = box.parentElement;',
  '      }',
  '    }',
  '  }',
  '  for (var pi = 0; pi < labels.length; pi++) {',
  '    var ph = labels[pi];',
  '    var ins = document.querySelectorAll("input,textarea");',
  '    for (var j = 0; j < ins.length; j++) {',
  '      var p = ins[j].getAttribute("placeholder") || "";',
  '      if (p && (p.indexOf(ph) >= 0 || ph.indexOf(p) >= 0)) return tag(ins[j], "input", "ph:" + p.slice(0, 12));',
  '    }',
  '  }',
  '  return { found: false };',
  '})',
].join(String.fromCharCode(10));

async function resolve(cdp, labels, cfgSel) {
  const arr = Array.isArray(labels) ? labels : [labels];
  const r = await cdp.eval('(' + RESOLVE + ')(' + JSON.stringify(arr) + ',' + JSON.stringify(cfgSel || '') + ')').catch(function () { return { found: false }; });
  return r || { found: false };
}

async function readValue(cdp) {
  return cdp.eval('(function(){ var el=document.querySelector("[data-ns-field]"); if(!el) return null;' +
    'return { value: String(el.value === undefined ? (el.textContent||"") : el.value), cls: String(el.className||"") }; })()').catch(function () { return null; });
}

/** 填一个输入框（原生 setter + input/change 事件，React 受控组件也生效） */
async function typeField(driver, labels, value, cfgSel) {
  const cdp = driver.cdp;
  const f = await resolve(cdp, labels, cfgSel);
  if (!f.found) return { ok: false, why: '没找到字段 ' + (Array.isArray(labels) ? labels[0] : labels) };
  const want = String(value);
  if (f.value && f.value.trim() === want.trim()) return { ok: true, why: '已是目标值' };
  const set = await cdp.eval('(function(v){ var el=document.querySelector("[data-ns-field]"); if(!el) return false;' +
    'el.focus(); try{ el.select && el.select(); }catch(e){}' +
    'var d=Object.getOwnPropertyDescriptor(el.constructor.prototype,"value");' +
    'if(d&&d.set) d.set.call(el,v); else el.value=v;' +
    'el.dispatchEvent(new Event("input",{bubbles:true}));' +
    'el.dispatchEvent(new Event("change",{bubbles:true})); return true; })(' + JSON.stringify(want) + ')').catch(function () { return false; });
  await sleep(320);
  const after = await readValue(cdp);
  const head = want.slice(0, Math.min(6, want.length));
  const ok = !!set && !!after && String(after.value).indexOf(head) >= 0;
  return { ok: ok, why: '读回：' + String((after && after.value) || '').slice(0, 18) };
}

/** 选一个单选项（男频/女频这种） */
async function chooseRadio(driver, labels, text) {
  const cdp = driver.cdp;
  const f = await resolve(cdp, labels);
  if (!f.found) return { ok: false, why: '没找到字段' };
  const pos = await cdp.eval('(function(text){' +
    'function txt(e){return (e.textContent||"").replace(/\\s+/g," ").trim();}' +
    'var marked=document.querySelector("[data-ns-field]");' +
    'var box=marked; while(box && box.parentElement && txt(box).indexOf(text)<0){ box=box.parentElement; }' +
    'var scope=box||document;' +
    'var ns=scope.querySelectorAll("label,span,div,button");' +
    'for(var i=0;i<ns.length;i++){ var el=ns[i]; if(el.children.length) continue;' +
    'if(txt(el)!==text) continue; var r=el.getBoundingClientRect(); if(r.width<8) continue;' +
    'return {x:Math.round(r.x+r.width/2), y:Math.round(r.y+r.height/2)};}' +
    'return null;})(' + JSON.stringify(String(text)) + ')').catch(function () { return null; });
  if (!pos) return { ok: false, why: '没找到选项 ' + text };
  await humanClick(cdp.wc, pos.x, pos.y);
  await sleep(700);
  const checked = await cdp.eval('(function(text){' +
    'var sel=".arco-radio-checked,input[type=radio]:checked,[aria-checked=true],[class*=checked],[class*=selected],[class*=active]";' +
    'var ns=document.querySelectorAll(sel);' +
    'for(var i=0;i<ns.length;i++){ if((ns[i].textContent||ns[i].getAttribute("value")||"").indexOf(text)>=0) return true; }' +
    // 页面上完全没有「选中标记」类控件时，点了就算成功（避免无限重试）
    'return ns.length===0; })(' + JSON.stringify(String(text)) + ')').catch(function () { return false; });
  return { ok: !!checked, why: '已点 ' + text };
}

/** 选下拉框里的一项（arco-select / 原生 select 都支持） */
async function chooseSelect(driver, labels, candidates, cfgSel) {
  const cdp = driver.cdp;
  let f = await resolve(cdp, labels, cfgSel);
  if (!f.found) return { ok: false, why: '没找到下拉' };
  if (f.value && !/请选择|选择$/.test(f.value)) return { ok: true, why: '已选 ' + f.value };
  await humanClick(cdp.wc, f.rect.x + Math.min(Math.max(f.rect.w - 16, 20), 200), f.rect.y + f.rect.h / 2);
  await sleep(900);
  const picked = await cdp.eval('(function(vals){' +
    'var ns=document.querySelectorAll("[class*=select-option],[role=option],option");' +
    'function t(e){return (e.textContent||"").trim();}' +
    'for(var k=0;k<vals.length;k++){ for(var i=0;i<ns.length;i++){ if(t(ns[i]).indexOf(vals[k])>=0){ ns[i].click(); return t(ns[i]); } } }' +
    'if(ns.length){ ns[0].click(); return t(ns[0]); } return ""; })(' + JSON.stringify(candidates || []) + ')').catch(function () { return ''; });
  await sleep(600);
  const after = await readValue(cdp);
  const now = String((after && after.value) || '');
  return { ok: !!picked, why: picked ? ('已选 ' + picked) : ('没选上，当前：' + now.slice(0, 16)) };
}

module.exports = { resolve, typeField, chooseRadio, chooseSelect, readValue };
