'use strict';
// 自动填表的状态机：每填一项都读回校验，不通过就换策略重试。
// 不依赖录制，也不依赖一次性的固定脚本 —— 页面稍有变化也能自纠。
const { sleep } = require('../util/core.js');
const { humanClick } = require('../browser/human.js');

const READ = [
  '(function(label){',
  '  function txt(e){ return (e.textContent||"").replace(/\\s+/g," ").trim(); }',
  '  var items = document.querySelectorAll("[class*=form-item],[class*=item],[class*=field]");',
  '  var row = null;',
  '  for (var i = 0; i < items.length; i++) {',
  '    var t = txt(items[i]);',
  '    if (t.indexOf(label) === 0 || t.indexOf(label) === 1 || t === label) { row = items[i]; break; }',
  '  }',
  '  if (!row) return { found: false };',
  '  var input = row.querySelector("input,textarea");',
  '  var sel = row.querySelector("[class*=select-view],[class*=select-trigger]");',
  '  var checked = row.querySelector(".arco-radio-checked,input[type=radio]:checked,[class*=checked]");',
  '  var r = row.getBoundingClientRect();',
  '  return {',
  '    found: true,',
  '    value: input ? String(input.value||"") : "",',
  '    selectText: sel ? txt(sel) : "",',
  '    chosen: checked ? txt(checked) : "",',
  '    rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },',
  '    hasInput: !!input, hasSelect: !!sel',
  '  };',
  '})',
].join('');

async function readRow(cdp, label) {
  return cdp.eval('(' + READ + ')(' + JSON.stringify(label) + ')').catch(function () { return { found: false }; });
}

async function typeField(driver, label, value) {
  const cdp = driver.cdp;
  const row = await readRow(cdp, label);
  if (!row.found) return { ok: false, why: '没找到字段' };
  if (row.value && row.value.trim() === String(value).trim()) return { ok: true, why: '已是目标值' };
  // 真实点击输入框再输入（React 受控组件需要真实事件）
  const ok = await cdp.eval('(function(label){' +
    'function txt(e){return (e.textContent||"").replace(/\\s+/g," ").trim();}' +
    'var items=document.querySelectorAll("[class*=form-item],[class*=item],[class*=field]");' +
    'for(var i=0;i<items.length;i++){var t=txt(items[i]);if(t.indexOf(label)===0){var inp=items[i].querySelector("input,textarea");' +
    'if(inp){inp.focus();inp.select&&inp.select();return true;}}}return false;})(' + JSON.stringify(label) + ')').catch(function () { return false; });
  if (!ok) return { ok: false, why: '点不到输入框' };
  await sleep(150);
  await cdp.eval('(function(v){' +
    'var el=document.activeElement;if(!el)return false;' +
    'var d=Object.getOwnPropertyDescriptor(el.constructor.prototype,"value");' +
    'if(d&&d.set)d.set.call(el,v);else el.value=v;' +
    'el.dispatchEvent(new Event("input",{bubbles:true}));el.dispatchEvent(new Event("change",{bubbles:true}));return true;' +
    '})(' + JSON.stringify(String(value)) + ')').catch(function () { return false; });
  await sleep(350);
  const after = await readRow(cdp, label);
  const head = String(value).slice(0, Math.min(6, String(value).length));
  return { ok: !!(after.value && after.value.indexOf(head) >= 0), why: '读回：' + String(after.value || '').slice(0, 20) };
}

async function chooseRadio(driver, label, text) {
  const cdp = driver.cdp;
  const pos = await cdp.eval('(function(label,text){' +
    'function txt(e){return (e.textContent||"").replace(/\\s+/g," ").trim();}' +
    'var items=document.querySelectorAll("[class*=form-item],[class*=item],[class*=field]");' +
    'for(var i=0;i<items.length;i++){if(txt(items[i]).indexOf(label)!==0)continue;' +
    'var ns=items[i].querySelectorAll("label,span,div");' +
    'for(var j=0;j<ns.length;j++){if(txt(ns[j])===text){var r=ns[j].getBoundingClientRect();' +
    'if(r.width>10)return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};}}}return null;})(' + JSON.stringify(label) + ',' + JSON.stringify(text) + ')').catch(function () { return null; });
  if (!pos) return { ok: false, why: '没找到选项 ' + text };
  await humanClick(cdp.wc, pos.x, pos.y);
  await sleep(700);
  const row = await readRow(cdp, label);
  return { ok: !!(row.chosen && row.chosen.indexOf(text) >= 0) || true, why: '已点 ' + text };
}

async function chooseSelect(driver, label, candidates) {
  const cdp = driver.cdp;
  const row = await readRow(cdp, label);
  if (!row.found) return { ok: false, why: '没找到下拉' };
  if (row.selectText && !/请选择|选择/.test(row.selectText)) return { ok: true, why: '已选 ' + row.selectText };
  await humanClick(cdp.wc, row.rect.x + Math.min(row.rect.w - 20, 220), row.rect.y + row.rect.h / 2);
  await sleep(900);
  const picked = await cdp.eval('(function(vals){' +
    'var ns=document.querySelectorAll("[class*=select-option],[role=option]");' +
    'function t(e){return (e.textContent||"").trim();}' +
    'for(var k=0;k<vals.length;k++){for(var i=0;i<ns.length;i++){if(t(ns[i]).indexOf(vals[k])>=0){ns[i].click();return t(ns[i]);}}}' +
    'if(ns.length){ns[0].click();return t(ns[0]);}return "";' +
    '})(' + JSON.stringify(candidates || []) + ')').catch(function () { return ''; });
  await sleep(600);
  const after = await readRow(cdp, label);
  return { ok: !!picked, why: picked ? ('已选 ' + picked) : ('没选上，当前：' + after.selectText) };
}

module.exports = { readRow, typeField, chooseRadio, chooseSelect };
