'use strict';

const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');

// 零依赖内嵌浏览器 CDP 调试代理。
// HTTP + 原生 WebSocket（RFC 6455，仅文本帧），仅绑定 127.0.0.1，
// 把 Chrome DevTools Protocol 代理到 BrowserManager 标签页的
// webContents.debugger。只依赖 Node 内置模块，不新增 npm 依赖。

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const CRLF = String.fromCharCode(13, 10); // \r\n as two literal chars (no template-escape interpretation)
const HOST = '127.0.0.1';
const DEFAULT_PORT = 9527;

let kernel = null;
let server = null;
let listenPort = null;
const conns = new Map(); // socket -> { destroy }

function getBrowser() {
  if (!kernel || !kernel.ctx) return null;
  return kernel.ctx.browser || null;
}

function readPort(opts) {
  if (opts && Number.isFinite(opts.port) && opts.port >= 0 && opts.port <= 65535) return opts.port;
  const settings = kernel && kernel.ctx && kernel.ctx.settings;
  if (settings && typeof settings.get === 'function') {
    const v = settings.get('browser.debugPort');
    if (Number.isFinite(v) && v >= 0 && v <= 65535) return v;
  }
  return DEFAULT_PORT;
}

function findTab(browser, id) {
  if (!browser) return null;
  const tabs = browser.tabs;
  if (tabs && typeof tabs.get === 'function') {
    const t = tabs.get(id);
    if (t) return t;
  }
  if (typeof browser.active === 'function') {
    const a = browser.active();
    if (a) return a;
  }
  return null;
}

function listTabs() {
  const browser = getBrowser();
  const out = [];
  if (!browser) return out;
  let tabs = null;
  if (browser.tabs && typeof browser.tabs === 'object') {
    tabs = typeof browser.tabs.get === 'function'
      ? Array.from(browser.tabs.values())
      : Array.isArray(browser.tabs)
        ? browser.tabs
        : null;
  }
  if (!tabs && typeof browser.state === 'function') {
    try { tabs = browser.state().tabs || []; } catch (e) { tabs = null; }
  }
  if (!Array.isArray(tabs)) return out;
  for (const t of tabs) {
    if (!t) continue;
    out.push({ id: t.id, title: t.title, url: t.url });
  }
  return out;
}

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj || {});
  const len = Buffer.byteLength(body);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': len,
    'Connection': 'close',
  });
  res.end(body);
}

function okHost(req) {
  const host = req.headers && req.headers.host;
  if (!host) return false;
  return host.split(':')[0] === HOST;
}

// ---------- WebSocket 帧（服务端发帧不掩码）----------

function writeFrameHead(head, opcode, payloadLen) {
  head[0] = 0x80 | opcode; // FIN
  if (payloadLen < 126) {
    head[1] = payloadLen;
  } else if (payloadLen < 65536) {
    head[1] = 126;
    head.writeUInt16BE(payloadLen, 2);
  } else {
    head[1] = 127;
    head.writeUInt32BE(0, 2);
    head.writeUInt32BE(payloadLen, 6);
  }
}

function sendTextFrame(socket, text) {
  const payload = Buffer.from(text, 'utf8');
  const head = Buffer.alloc(payload.length < 126 ? 2 : payload.length < 65536 ? 4 : 10);
  writeFrameHead(head, 0x1, payload.length);
  socket.write(Buffer.concat([head, payload]));
}

function sendCloseFrame(socket, code) {
  const payload = Buffer.alloc(2);
  payload.writeUInt16BE(code || 1000, 0);
  const head = Buffer.alloc(4);
  writeFrameHead(head, 0x8, 2);
  head.writeUInt16BE(payload.length, 2);
  socket.write(Buffer.concat([head, payload]));
}

function sendPongFrame(socket, payload) {
  const head = Buffer.alloc(payload.length < 126 ? 2 : 4);
  writeFrameHead(head, 0xa, payload.length);
  socket.write(Buffer.concat([head, payload]));
}

// ---------- HTTP ----------

function onRequest(req, res) {
  // WebSocket 升级请求由 onUpgrade 处理，这里不响应，避免 res.end() 破坏握手 socket；
  if (req.headers.upgrade) return;
  if (!okHost(req)) {
    sendJson(res, 403, { ok: false, error: 'only 127.0.0.1 is allowed', host: req.headers.host });
    return;
  }
  const path = String(req.url || '').split('?')[0];
  if (path === '/json/version') {
    sendJson(res, 200, { Browser: 'Moyin-NovelStudio', 'Protocol-Version': '1.3' });
    return;
  }
  if (path === '/json/list') {
    const tabs = listTabs().map(function (t) {
      return Object.assign({
        type: 'page',
        webSocketDebuggerUrl: 'ws://' + HOST + ':' + listenPort + '/devtools/page/' + t.id,
      }, t);
    });
    sendJson(res, 200, tabs);
    return;
  }
  if (path === '/health') {
    sendJson(res, 200, { ok: true });
    return;
  }
  sendJson(res, 404, { ok: false, error: 'not found' });
}

function onUpgrade(req, socket, head) {
  if (!okHost(req)) {
    try { socket.write('HTTP/1.1 403 Forbidden' + CRLF + 'Connection: close' + CRLF + 'Content-Length: 0' + CRLF + CRLF); } catch (e) {}
    try { socket.destroy(); } catch (e) {}
    return;
  }

  const url = String(req.url || '');
  const m = url.match(/^\/devtools\/page\/([^\/#?]+)/);
  const tabId = m ? m[1] : null;
  const browser = getBrowser();
  const tab = tabId ? findTab(browser, tabId) : null;
  const wc = tab && tab.view && tab.view.webContents;

  const key = req.headers['sec-websocket-key'];
  if (!key || !tab || !wc || !wc.debugger) {
    const accept = key ? crypto.createHash('sha1').update(key + WS_GUID).digest('base64') : '';
    var res = 'HTTP/1.1 101 Switching Protocols' + CRLF + 'Upgrade: websocket' + CRLF + 'Connection: Upgrade' + CRLF;
    if (accept) res += 'Sec-WebSocket-Accept: ' + accept + CRLF;
    res += CRLF;
    try { socket.write(res); } catch (e) { try { socket.destroy(); } catch (_) {} return; }
    setImmediate(function () {
      if (!tab) {
        try { sendTextFrame(socket, JSON.stringify({ error: 'tab not found: ' + String(tabId) })); } catch (e) {}
      } else {
        try { sendTextFrame(socket, JSON.stringify({ error: 'webContents debugger unavailable for tab ' + String(tabId) })); } catch (e) {}
      }
      try { socket.destroy(); } catch (e) {}
    });
    return;
  }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  try {
    socket.write(
      'HTTP/1.1 101 Switching Protocols' + CRLF +
      'Upgrade: websocket' + CRLF +
      'Connection: Upgrade' + CRLF +
      'Sec-WebSocket-Accept: ' + accept + CRLF +
      CRLF
    );
  } catch (e) {
    try { socket.destroy(); } catch (_) {}
    return;
  }

  let closing = false;
  let buf = Buffer.alloc(0);
  let attached = false;

  function destroyConn() {
    if (closing) return;
    closing = true;
    try {
      if (attached && wc.debugger && wc.debugger.isAttached()) {
        wc.debugger.removeListener('message', onDebuggerMessage);
        wc.debugger.detach();
      }
    } catch (e) {}
    try { socket.destroy(); } catch (e) {}
  }

  // Electron debugger 'message' 事件为 (event, message{method,params})；兼容 (event, method, params)。
  function onDebuggerMessage() {
    if (closing) return;
    var args = Array.prototype.slice.call(arguments);
    var method, params;
    for (var i = 0; i < args.length; i++) {
      if (args[i] && typeof args[i] === 'object' && typeof args[i].method === 'string') {
        method = args[i].method;
        params = args[i].params || {};
        break;
      }
    }
    if (typeof method === 'undefined') {
      for (var j = 0; j < args.length; j++) {
        if (typeof args[j] === 'string') { method = args[j]; break; }
      }
      if (typeof method === 'string') {
        for (var k = 0; k < args.length - 1; k++) {
          if (args[k] === method) {
            var nxt = args[k + 1];
            if (nxt && typeof nxt === 'object' && typeof nxt.method === 'undefined') params = nxt;
            break;
          }
        }
      }
    }
    if (typeof method !== 'string') return;
    if (!params) params = {};
    try {
      sendTextFrame(socket, JSON.stringify({ method: method, params: params }));
    } catch (e) { destroyConn(); }
  }

  function sendCommandReply(id, method, params) {
    var done = function (err, result) {
      if (closing) return;
      try {
        if (err) sendTextFrame(socket, JSON.stringify({ id: id, error: { code: -32603, message: String(err.message || err) } }));
        else sendTextFrame(socket, JSON.stringify({ id: id, result: result || {} }));
      } catch (e) { destroyConn(); }
    };
    try {
      wc.debugger.sendCommand(method, params || {}, done);
    } catch (e) {
      done(e);
    }
  }

  function onFrame(opcode, payload) {
    if (closing) return;
    if (opcode === 0x1) {
      var msg;
      try { msg = JSON.parse(payload.toString('utf8')); } catch (e) { return; }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.id === 'undefined' || typeof msg.method !== 'string') return;
      sendCommandReply(msg.id, msg.method, msg.params);
    } else if (opcode === 0x8) {
      var code = payload.length >= 2 ? payload.readUInt16BE(0) : 1000;
      try { sendCloseFrame(socket, code); } catch (e) {}
      closing = true;
      setImmediate(destroyConn);
    } else if (opcode === 0x9) {
      try { sendPongFrame(socket, payload); } catch (e) { destroyConn(); }
    }
  }

  function onData(chunk) {
    if (closing) return;
    buf = Buffer.concat([buf, chunk]);
    drain();
  }

  function drain() {
    for (;;) {
      if (buf.length < 2) return;
      var b0 = buf[0];
      var b1 = buf[1];
      var opcode = b0 & 0x0f;
      var masked = !!(b1 & 0x80);
      var len = b1 & 0x7f;
      var ext = 2;
      var frameLen = len;
      if (len === 126) {
        if (buf.length < 4) return;
        frameLen = buf.readUInt16BE(2);
        ext = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        if (buf.readUInt32BE(2) !== 0) { try { sendCloseFrame(socket, 1009); } catch (e) {} closing = true; setImmediate(destroyConn); return; }
        frameLen = buf.readUInt32BE(6);
        ext = 10;
      }
      if (!masked) { try { sendCloseFrame(socket, 1002); } catch (e) {} closing = true; setImmediate(destroyConn); return; }
      var total = ext + 4 + frameLen;
      if (buf.length < total) return;
      var mask = buf.slice(ext, ext + 4);
      var payload = Buffer.allocUnsafe(frameLen);
      for (var i = 0; i < frameLen; i++) payload[i] = buf[ext + 4 + i] ^ mask[i % 4];
      buf = buf.slice(total);
      onFrame(opcode, payload);
      if (opcode === 0x8) { closing = true; return; }
    }
  }

  try {
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      attached = true;
    }
    wc.debugger.on('message', onDebuggerMessage);
  } catch (e) {
    try { sendTextFrame(socket, JSON.stringify({ error: 'debugger attach failed: ' + String(e.message || e) })); } catch (_) {}
    destroyConn();
    return;
  }

  conns.set(socket, { destroy: destroyConn });
  socket.on('data', onData);
  socket.on('error', destroyConn);
  socket.on('close', destroyConn);
  socket.on('end', destroyConn);
  socket.resume();
  if (head && head.length) onData(head);
}

// ---------- 生命周期 ----------

function init(kernel_) {
  kernel = kernel_;
  if (kernel && typeof kernel.register === 'function') {
    kernel.register({
      id: 'browser:debugStart',
      group: '浏览器',
      title: '启动调试接口',
      desc: '在 127.0.0.1 上启动 CDP 调试端点',
      params: { type: 'object', properties: { port: { type: 'number' } } },
      danger: 'safe',
      tags: ['browser', 'debug'],
      run: async function (ctx, args, h) {
        return await start(kernel, { port: args && args.port });
      },
    });
    kernel.register({
      id: 'browser:debugStop',
      group: '浏览器',
      title: '停止调试接口',
      desc: '关闭 127.0.0.1 CDP 调试端点',
      params: { type: 'object', properties: {} },
      danger: 'safe',
      tags: ['browser', 'debug'],
      run: async function (ctx, args, h) {
        await stop();
        return status();
      },
    });
    kernel.register({
      id: 'browser:debugStatus',
      group: '浏览器',
      title: '调试接口状态',
      desc: '查看调试端点运行状态和已连接标签',
      params: { type: 'object', properties: {} },
      danger: 'safe',
      tags: ['browser', 'debug'],
      run: function (ctx, args, h) {
        return status();
      },
    });
  }
  return { ok: true };
}

function start(kernel_, opts) {
  kernel = kernel_ || kernel;
  opts = opts || {};
  var port = readPort(opts);
  if (server) {
    if (listenPort === port) return status();
    return stop().then(function () { return startListening(port); });
  }
  return startListening(port);
}

function startListening(port) {
  return new Promise(function (resolve, reject) {
    var s = http.createServer(onRequest);
    s.on('upgrade', onUpgrade);
    var logger = kernel && kernel.ctx && kernel.ctx.logger;
    s.on('error', function (err) {
      if (logger && typeof logger.warn === 'function') logger.warn('debugserver', 'server error: ' + err.message);
      else console.error('[debugserver] server error:', err && err.stack ? err.stack : err);
    });
    s.listen(port, HOST, function (err) {
      if (err) {
        server = null;
        reject(err);
        return;
      }
      server = s;
      listenPort = server.address().port;
      resolve(status());
    });
  });
}

async function stop() {
  var s = server;
  server = null;
  listenPort = null;
  for (var _i of conns.values()) {
    try { _i.destroy(); } catch (e) {}
  }
  conns.clear();
  if (!s) return;
  await new Promise(function (resolve) { s.close(resolve); });
}

function status() {
  return {
    running: !!server,
    port: listenPort ? listenPort : null,
    tabs: listTabs(),
  };
}

module.exports = { init: init, start: start, stop: stop, status: status };

