'use strict';
// 录制 / 回放：与其猜选择器，不如让用户手动点一遍，程序原样重放。
const { sleep } = require('../util/core.js');
const { humanClick } = require('../browser/human.js');

/** 注入到页面的录制脚本：把点击/输入都记进 window.__nsMacro */
const RECORDER = [
  '(function(){',
  '  if (window.__nsMacroOn) return "already";',
  '  window.__nsMacroOn = true; window.__nsMacro = [];',
  '  function sel(el) {',
  '    if (!el || el.nodeType !== 1) return "";',
  '    if (el.id) return "#" + el.id;',
  '    var path = [];',
  '    while (el && el.nodeType === 1 && path.length < 5) {',
  '      var tag = el.tagName.toLowerCase();',
  '      var idx = 0, sib = el.parentElement ? el.parentElement.children : [];',
  '      for (var i = 0; i < sib.length; i++) { if (sib[i] === el) break; if (sib[i].tagName === el.tagName) idx++; }',
  '      var cls = (el.className && el.className.toString ? el.className.toString().split(/\\s+/)[0] : "");',
  '      path.unshift(tag + (cls ? "." + cls : "") + ":nth-of-type(" + (idx + 1) + ")");',
  '      el = el.parentElement;',
  '    }',
  '    return path.join(" > ");',
  '  }',
  '  document.addEventListener("click", function(e){',
  '    var el = e.target; if (!el) return;',
  '    var txt = (el.innerText || el.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 20);',
  '    window.__nsMacro.push({ a: "click", s: sel(el), t: txt, x: Math.round(e.clientX), y: Math.round(e.clientY) });',
  '  }, true);',
  '  document.addEventListener("change", function(e){',
  '    var el = e.target; if (!el) return;',
  '    window.__nsMacro.push({ a: "value", s: sel(el), v: String(el.value === undefined ? "" : el.value), t: (el.getAttribute("placeholder") || "") });',
  '  }, true);',
  '  return "ok";',
  '})()',
].join('');

async function startRecording(wc) {
  await wc.executeJavaScript(RECORDER);
  await wc.executeJavaScript('window.__nsMacro = []; "cleared"');
}

async function drain(wc) {
  return wc.executeJavaScript('(function(){ var a = window.__nsMacro || []; window.__nsMacro = []; return a; })()').catch(function () { return []; });
}

async function stopRecording(wc) {
  const events = await drain(wc);
  await wc.executeJavaScript('window.__nsMacroOn = false; "stopped"').catch(function () {});
  return events || [];
}

function compress(events) {
  const out = [];
  (events || []).forEach(function (e) {
    if (!e || !e.s) return;
    if (e.a === 'click') {
      if (e.t && e.t.length > 20) return;
      out.push({ a: 'click', s: e.s, t: e.t || '', x: e.x, y: e.y });
    } else if (e.a === 'value') {
      if (!e.v) return;
      const last = out[out.length - 1];
      if (last && last.a === 'value' && last.s === e.s) { last.v = e.v; return; }
      out.push({ a: 'value', s: e.s, v: e.v, t: e.t || '' });
    }
  });
  return out;
}

async function replay(wc, steps, emit) {
  const list = steps || [];
  let ok = 0;
  for (let i = 0; i < list.length; i++) {
    const st = list[i];
    try {
      if (st.a === 'value') {
        const done = await wc.executeJavaScript('(function(s, v){' +
          'var el = null; try { el = document.querySelector(s); } catch (e) {}' +
          'if (!el) return false; el.focus();' +
          'var setter = Object.getOwnPropertyDescriptor(el.constructor.prototype, "value").set;' +
          'if (setter) setter.call(el, v); else el.value = v;' +
          'el.dispatchEvent(new Event("input", { bubbles: true }));' +
          'el.dispatchEvent(new Event("change", { bubbles: true })); return true;' +
          '})(' + JSON.stringify(st.s) + ',' + JSON.stringify(st.v) + ')').catch(function () { return false; });
        if (done) ok++;
        emit && emit({ type: 'meta', text: '回放 填「' + (st.t || st.s).slice(0, 16) + '」' + (done ? '成功' : '失败') });
      } else {
        const box = await wc.executeJavaScript('(function(s){ try { var el = document.querySelector(s); if (!el) return null; var r = el.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; } catch (e) { return null; } })(' + JSON.stringify(st.s) + ')').catch(function () { return null; });
        const pt = box || (st.x ? { x: st.x, y: st.y } : null);
        if (!pt) { emit && emit({ type: 'warn', text: '回放 找不到「' + (st.t || st.s).slice(0, 16) + '」' }); continue; }
        await humanClick(wc, pt.x, pt.y);
        ok++;
        emit && emit({ type: 'meta', text: '回放 点「' + (st.t || st.s).slice(0, 16) + '」' });
      }
      await sleep(700);
    } catch (e) {
      emit && emit({ type: 'warn', text: '回放第 ' + (i + 1) + ' 步失败：' + e.message });
    }
  }
  return { ok: ok, total: list.length };
}

module.exports = { startRecording, stopRecording, drain, compress, replay };
