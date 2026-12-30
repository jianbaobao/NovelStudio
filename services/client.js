'use strict';

/**
 * 轻量 HTTP 客户端：主应用 / Writer 通过它调用独立的 knowledge-service 和 ai-service。
 * 统一约定：服务返回 { ok:true, data } 或 { ok:false, error }；本客户端解包后返回 data。
 */
function clean(obj) {
  const o = {};
  for (const k in obj) {
    const v = obj[k];
    if (v !== undefined && v !== null && v !== '') o[k] = v;
  }
  return o;
}

async function request(baseUrl, method, path, body, opts) {
  opts = opts || {};
  const url = String(baseUrl || '').replace(/\/+$/, '') + path;
  const timeout = opts.timeout || 15000;
  const ctrl = new AbortController();
  const timer = setTimeout(function () { try { ctrl.abort(); } catch (e) {} }, timeout);
  try {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await fetch(url, {
      method: method,
      headers: headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    let json = null;
    try { json = await res.json(); } catch (e) { json = null; }
    if (!res.ok) {
      const msg = (json && json.error) || ('HTTP ' + res.status);
      const err = new Error(msg); err.status = res.status; throw err;
    }
    if (json && json.ok === false) {
      const err = new Error(json.error || '服务错误'); err.status = res.status; throw err;
    }
    return json ? json.data : null;
  } finally {
    clearTimeout(timer);
  }
}

function createClient(baseUrl, opts) {
  return {
    baseUrl: baseUrl,
    get: function (path, q) {
      const qs = q ? ('?' + new URLSearchParams(clean(q)).toString()) : '';
      return request(baseUrl, 'GET', path + qs, undefined, opts);
    },
    post: function (path, body) { return request(baseUrl, 'POST', path, body, opts); },
    request: function (method, path, body) { return request(baseUrl, method, path, body, opts); },
    health: async function () {
      try {
        const d = await request(baseUrl, 'GET', '/health', undefined, { timeout: 2000 });
        return !!(d && d.ok !== false);
      } catch (e) { return false; }
    },
  };
}

module.exports = { createClient: createClient, request: request, clean: clean };