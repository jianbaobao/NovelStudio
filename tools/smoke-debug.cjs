'use strict';
// tools/smoke-debug.cjs
// 零依赖冒烟测试：不依赖 Electron，mock 一个 kernel.ctx.browser，
// 验证 /json/version、/json/list、/health 三个 HTTP 端点与 WebSocket 握手及一次 CDP 往返。

const http = require('node:http');
const net = require('node:crypto') && require('node:net');
const crypto = require('node:crypto');

const DS = require('../app/browser/debugserver.js');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const HOST = '127.0.0.1';
let PORT = null;
let failures = 0;
function check(name, cond, extra) {
  console.log((cond ? 'PASS' : 'FAIL') + ' - ' + name + (extra ? ' | ' + extra : ''));
  if (!cond) failures++;
}

function httpGet(path) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: HOST, port: PORT, path, timeout: 5000 }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => { resolve({ status: res.statusCode, headers: res.headers, body: data }); });
    });
    req.on('error', reject);
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
  });
}

// 构造带掩码的 WebSocket 文本帧（客户端->服务端必须掩码）
function maskFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const mask = Buffer.from([0x11, 0x22, 0x33, 0x44]);
  const framed = Buffer.allocUnsafe(2 + 4 + payload.length);
  framed[0] = 0x80 | 0x1; // FIN + text
  framed[1] = 0x80 | payload.length; // masked, len < 126
  mask.copy(framed, 2);
  for (let i = 0; i < payload.length; i++) framed[2 + 4 + i] = payload[i] ^ mask[i % 4];
  return framed;
}

function readUntil(socket, marker, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; reject(new Error('readUntil timeout: ' + marker)); } }, timeoutMs);
    socket.on('data', (c) => {
      buf += c.toString('latin1');
      if (buf.includes(marker) && !done) {
        done = true; clearTimeout(t); resolve(buf);
      }
    });
    socket.on('error', (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
  });
}

function wsConnect(path) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.connect({ host: HOST, port: PORT }, () => {
      const req =
        'GET ' + path + ' HTTP/1.1' + '\r\n' +
        'Host: ' + HOST + ':' + PORT + '\r\n' +
        'Upgrade: websocket' + '\r\n' +
        'Connection: Upgrade' + '\r\n' +
        'Sec-WebSocket-Key: ' + key + '\r\n' +
        'Sec-WebSocket-Version: 13' + '\r\n' +
        '\r\n';
      socket.write(req);
    });
    let buf = '';
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; socket.destroy(); reject(new Error('ws handshake timeout')); } }, 5000);
    socket.on('data', (c) => {
      buf += c.toString('latin1');
      if (buf.includes('\r\n\r\n') && !done) {
        done = true; clearTimeout(t); resolve({ socket, head: buf });
      }
    });
    socket.on('error', (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
  });
}

function readWsFrame(socket) {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    let done = false;
    const t = setTimeout(() => { if (!done) { done = true; reject(new Error('ws frame timeout')); } }, 5000);
    function step() {
      if (buf.length < 2) return;
      const b0 = buf[0], b1 = buf[1];
      const opcode = b0 & 0x0f;
      const len = b1 & 0x7f;
      let ext = 2, frameLen = len;
      if (len === 126) { if (buf.length < 4) return; frameLen = buf.readUInt16BE(2); ext = 4; }
      else if (len === 127) { if (buf.length < 10) return; frameLen = Number(buf.readBigUInt64BE(6)); ext = 10; }
      const total = ext + frameLen;
      if (buf.length < total) return;
      const payload = buf.slice(ext, ext + frameLen);
      buf = buf.slice(total);
      done = true; clearTimeout(t);
      resolve({ opcode, payload: payload.toString('utf8') });
    }
    socket.on('data', (c) => { buf = Buffer.concat([buf, c]); step(); });
    socket.on('error', (e) => { if (!done) { done = true; clearTimeout(t); reject(e); } });
    step();
  });
}

async function main() {
  // ---------- mock browser ----------
  const calls = [];
  const debuggerApi = {
    attached: false,
    attach(v) { this.attached = true; },
    isAttached() { return this.attached; },
    detach() { this.attached = false; },
    on() {},
    removeListener() {},
    sendCommand(method, params, cb) {
      calls.push({ method, params });
      // 模拟 CDP 返回
      if (method === 'Browser.getVersion') cb(null, { product: 'Moyin-NovelStudio', protocolVersion: '1.3', revision: '@' });
      else if (method === 'Page.captureScreenshot') cb(null, { data: 'iVBORw0KGgo=' });
      else cb(null, {});
    },
    emitMessage(method, params) {
      // Electron debugger 'message' 事件签名为 (event, message{method,params})
      if (this._onMessage) this._onMessage({}, { method: method, params: params });
    },
  };
  // wire 'on'/'removeListener' to capture message events
  debuggerApi.on = function (ev, listener) { if (ev === 'message') this._onMessage = listener; };
  debuggerApi.removeListener = function () {};

  const tab = {
    id: 'tab-smoke-1',
    title: '冒烟测试页',
    url: 'https://example.com/',
    view: { webContents: { debugger: debuggerApi } },
  };
  const browser = {
    tabs: new Map([['tab-smoke-1', tab]]),
    active() { return tab; },
    state() { return { tabs: [tab] }; },
  };
  const caps = [];
  const kernel = {
    ctx: { browser, settings: { get(k) { return k === 'browser.debugPort' ? undefined : undefined; } }, logger: { warn() {} } },
    register: function (cap) { caps.push(cap); },
  };

  DS.init(kernel);
  check('init returns ok', typeof kernel.register === 'function', 'init 返回');
  check('init registers 3 capabilities', caps.length === 3, 'caps=' + caps.length);
  const capIds = caps.map(function (c) { return c.id; });
  check('capability ids', capIds.indexOf('browser:debugStart') >= 0 && capIds.indexOf('browser:debugStop') >= 0 && capIds.indexOf('browser:debugStatus') >= 0, capIds.join(','));
  check('all capabilities danger safe + run', caps.every(function (c) { return c.danger === 'safe' && typeof c.run === 'function'; }), '');

  // start (port 0 -> ephemeral)
  const st = await DS.start(kernel, { port: 0 });
  PORT = st.port;
  check('start returns running + port', st.running === true && Number.isFinite(st.port) && st.port > 0, 'port=' + PORT);
  check('start idempotent', (await DS.start(kernel, { port: PORT })).port === PORT, 'repeat start same port');

  // ---------- HTTP endpoints ----------
  const version = await httpGet('/json/version');
  check('GET /json/version status 200', version.status === 200, 'status=' + version.status);
  if (version.status === 200) {
    const vj = JSON.parse(version.body);
    check('/json/version Browser', vj.Browser === 'Moyin-NovelStudio', JSON.stringify(vj));
    check('/json/version Protocol-Version', vj['Protocol-Version'] === '1.3', JSON.stringify(vj));
  }

  const health = await httpGet('/health');
  check('GET /health status 200', health.status === 200, 'status=' + health.status);
  if (health.status === 200) check('/health ok:true', JSON.parse(health.body).ok === true, health.body);

  const list = await httpGet('/json/list');
  check('GET /json/list status 200', list.status === 200, 'status=' + list.status);
  if (list.status === 200) {
    const arr = JSON.parse(list.body);
    check('/json/list is array with 1 tab', Array.isArray(arr) && arr.length === 1, 'len=' + arr.length);
    if (arr.length === 1) {
      const t = arr[0];
      check('/json/list tab fields', t.id === 'tab-smoke-1' && t.type === 'page' && t.title === '冒烟测试页' && t.url === 'https://example.com/', JSON.stringify(t));
      check('/json/list webSocketDebuggerUrl', t.webSocketDebuggerUrl === 'ws://127.0.0.1:' + PORT + '/devtools/page/tab-smoke-1', t.webSocketDebuggerUrl);
    }
  }

  // ---------- WebSocket handshake + CDP round trip ----------
  const hs = await wsConnect('/devtools/page/tab-smoke-1');
  const headOk = hs.head.includes('101 Switching Protocols') && hs.head.includes('Sec-WebSocket-Accept');
  check('WS /devtools/page/:id 101 handshake', headOk, hs.head.split('\r\n')[0]);
  check('WS accept present', hs.head.includes('Sec-WebSocket-Accept: '), '');

  const sock = hs.socket;
  // send CDP command
  sock.write(maskFrame(JSON.stringify({ id: 42, method: 'Browser.getVersion', params: {} })));
  const frame = await readWsFrame(sock);
  check('WS text frame opcode', frame.opcode === 0x1, 'opcode=' + frame.opcode);
  if (frame.opcode === 0x1) {
    const rep = JSON.parse(frame.payload);
    check('WS CDP reply id=42', rep.id === 42 && rep.result && rep.result.product === 'Moyin-NovelStudio', JSON.stringify(rep));
  }

  // server->client: emit a debugger message, client should receive it
  debuggerApi.emitMessage('Page.loadEventFired', { timestamp: 123 });
  const pushed = await readWsFrame(sock);
  check('WS server->client Page.loadEventFired', pushed.opcode === 0x1 && JSON.parse(pushed.payload).method === 'Page.loadEventFired', JSON.stringify(pushed.payload));

  // close
  sock.destroy();
  await DS.stop();
  check('stop() not running', DS.status().running === false, '');
  check('stop() port null', DS.status().port === null, '');

  console.log('');
  console.log(failures === 0 ? '全部冒烟测试通过' : ('共 ' + failures + ' 个失败'));
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error('SMOKE_ERR', e && e.stack ? e.stack : e);
  process.exit(2);
});

