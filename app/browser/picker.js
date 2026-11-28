'use strict';

const BTN_STYLE = 'position:fixed;z-index:2147483647;padding:6px 10px;border-radius:8px;background:#7c5cff;color:#fff;font:12px/1.4 "Microsoft YaHei UI",sans-serif;box-shadow:0 6px 20px rgba(0,0,0,.4);pointer-events:none;white-space:nowrap;';

function pickerScript() {
  return '(' + String(function () {
    try { if (window.__nsPicker && window.__nsPicker.cancel) window.__nsPicker.cancel(); } catch (e) {}
    return new Promise(function (resolve) {
      var box = document.createElement('div');
      box.setAttribute('data-ns-picker', '1');
      box.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #7c5cff;background:rgba(124,92,255,.12);border-radius:4px;transition:all .05s;left:0;top:0;width:0;height:0;';
      var tip = document.createElement('div');
      tip.setAttribute('data-ns-picker', '1');
      tip.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;padding:5px 9px;border-radius:7px;background:#101321;color:#cfd3e6;border:1px solid #3a3f57;font:12px/1.4 "Microsoft YaHei UI",sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.5);white-space:nowrap;left:0;top:0;';
      tip.textContent = '移动鼠标选择元素 · 单击确定 · Esc 取消';
      document.documentElement.appendChild(box);
      document.documentElement.appendChild(tip);

      var done = false;
      function cleanup() {
        done = true;
        try { box.remove(); tip.remove(); } catch (e) {}
        document.removeEventListener('mousemove', onMove, true);
        document.removeEventListener('click', onClick, true);
        document.removeEventListener('keydown', onKey, true);
        window.removeEventListener('blur', onBlur);
        window.__nsPicker = null;
        Array.prototype.forEach.call(document.querySelectorAll('[data-ns-flash]'), function (n) { n.removeAttribute('data-ns-flash'); n.style.outline = ''; });
      }
      function describe(el) {
        return {
          tag: el.tagName.toLowerCase(),
          id: el.id || '',
          cls: (el.className && el.className.toString ? el.className.toString() : '').slice(0, 80),
          placeholder: el.getAttribute('placeholder') || '',
          text: (el.innerText || el.textContent || '').replace(/\s+/g, ' ').slice(0, 40),
          editable: !!el.isContentEditable,
        };
      }
      function cssPath(el) {
        if (!el || el.nodeType !== 1) return '';
        var parts = [];
        var cur = el;
        var depth = 0;
        while (cur && cur.nodeType === 1 && depth < 5) {
          var tag = cur.tagName.toLowerCase();
          if (tag === 'html' || tag === 'body') { parts.unshift(tag); break; }
          if (cur.id && /^[A-Za-z][\w-]*$/.test(cur.id) && document.querySelectorAll('#' + cur.id).length === 1) {
            parts.unshift('#' + cur.id);
            break;
          }
          var sel = tag;
          var cls = Array.prototype.slice.call(cur.classList || []).filter(function (c) {
            return /^[A-Za-z][\w-]*$/.test(c) && !/^(active|hover|focus|selected|open|show|on|visible)$/.test(c);
          }).slice(0, 2);
          if (cls.length) sel += '.' + cls.join('.');
          var parent = cur.parentElement;
          if (parent) {
            var same = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === cur.tagName; });
            if (same.length > 1) sel += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
          }
          parts.unshift(sel);
          cur = cur.parentElement;
          depth++;
        }
        var out = parts.join(' > ');
        try {
          if (document.querySelectorAll(out).length !== 1) {
            // 唯一性兜底：再往上加一层 nth-of-type
            if (el.parentElement) out = cssPathLevel(el, 6);
          }
        } catch (e) {}
        return out;
      }
      function cssPathLevel(el, levels) {
        var parts = [];
        var cur = el;
        var i = 0;
        while (cur && cur.nodeType === 1 && i < levels) {
          var tag = cur.tagName.toLowerCase();
          if (tag === 'html' || tag === 'body') { parts.unshift(tag); break; }
          var sel = tag;
          var parent = cur.parentElement;
          if (parent) {
            var same = Array.prototype.filter.call(parent.children, function (c) { return c.tagName === cur.tagName; });
            if (same.length > 1) sel += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
          }
          parts.unshift(sel);
          cur = cur.parentElement;
          i++;
        }
        return parts.join(' > ');
      }
      function onMove(e) {
        var el = e.target;
        if (!el || el.nodeType !== 1) return;
        var r = el.getBoundingClientRect();
        box.style.left = r.left + 'px';
        box.style.top = r.top + 'px';
        box.style.width = r.width + 'px';
        box.style.height = r.height + 'px';
        var label = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.getAttribute('placeholder') ? ': ' + el.getAttribute('placeholder') : '');
        tip.textContent = label.slice(0, 60) + ' · 单击确定';
        tip.style.left = Math.max(6, r.left) + 'px';
        tip.style.top = Math.max(6, r.top - 30) + 'px';
        window.__nsPickTarget = el;
      }
      function onClick(e) {
        e.preventDefault();
        e.stopPropagation();
        var el = window.__nsPickTarget || e.target;
        if (!el || el.nodeType !== 1) return;
        var sel = cssPath(el);
        var info = describe(el);
        cleanup();
        resolve({ ok: true, selector: sel, info: info });
      }
      function onKey(e) {
        if (e.key === 'Escape') { e.preventDefault(); cleanup(); resolve({ ok: false, reason: 'cancelled' }); }
      }
      function onBlur() { cleanup(); resolve({ ok: false, reason: 'blur' }); }
      document.addEventListener('mousemove', onMove, true);
      document.addEventListener('click', onClick, true);
      document.addEventListener('keydown', onKey, true);
      window.addEventListener('blur', onBlur);
      window.__nsPicker = { cancel: function () { cleanup(); resolve({ ok: false, reason: 'cancelled' }); } };
    });
  }) + ')()';
}

async function pickElement(webContents) {
  const res = await webContents.executeJavaScript(pickerScript(), true);
  return res || { ok: false, reason: 'no-result' };
}

async function cancelPick(webContents) {
  try {
    return await webContents.executeJavaScript('(function(){ if (window.__nsPicker) { window.__nsPicker.cancel(); return true; } return false; })()', true);
  } catch (e) { return false; }
}

async function flashElement(webContents, selector, ms) {
  const code = '(function(){' +
    'try{' +
    'var el = document.querySelector(' + JSON.stringify(selector) + ');' +
    'if(!el) return null;' +
    'el.scrollIntoView({block:"center"});' +
    'var old = el.style.outline, oldOff = el.style.outlineOffset;' +
    'el.style.outline = "2px solid #26c6da"; el.style.outlineOffset = "2px";' +
    'setTimeout(function(){ el.style.outline = old; el.style.outlineOffset = oldOff; }, ' + (ms || 1500) + ');' +
    'return { tag: el.tagName.toLowerCase(), text: (el.innerText||el.value||"").slice(0,40) };' +
    '}catch(e){ return null; }' +
  '})()';
  try { return await webContents.executeJavaScript(code, true); } catch (e) { return null; }
}

module.exports = { pickElement, cancelPick, flashElement };
