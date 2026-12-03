'use strict';
const { sleep } = require('../util/core.js');

class Cdp {
  constructor(webContents, logger) {
    this.wc = webContents;
    this.logger = logger;
    this.attached = false;
  }
  attach() {
    if (this.attached) return true;
    try {
      if (!this.wc.debugger.isAttached()) this.wc.debugger.attach('1.3');
      this.attached = true;
      return true;
    } catch (e) {
      if (this.logger) this.logger.warn('cdp', 'attach 失败：' + e.message);
      return false;
    }
  }
  detach() {
    try { if (this.wc.debugger.isAttached()) this.wc.debugger.detach(); } catch (e) {}
    this.attached = false;
  }
  send(method, params) {
    this.attach();
    const call = this.wc.debugger.sendCommand(method, params || {});
    // CDP 调用本身没有超时：页面导航/渲染进程繁忙时可能永远不返回，
    // 上层就会像卡死一样。这里统一兜底，超时直接拒绝。
    const limit = this.timeoutMs || 20000;
    let timer = null;
    const guard = new Promise(function (_, reject) {
      timer = setTimeout(function () { reject(new Error('CDP 超时（' + limit + 'ms）：' + method)); }, limit);
      if (timer.unref) timer.unref();
    });
    return Promise.race([call, guard]).finally(function () { if (timer) clearTimeout(timer); });
  }
  async eval(fnOrExpr, ...args) {
    const expression = typeof fnOrExpr === 'function'
      ? '(' + fnOrExpr.toString() + ')(' + args.map(a => JSON.stringify(a)).join(',') + ')'
      : String(fnOrExpr);
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (res && res.exceptionDetails) {
      const d = res.exceptionDetails.exception && res.exceptionDetails.exception.description;
      throw new Error('JS 异常: ' + (d || res.exceptionDetails.text));
    }
    return res && res.result ? res.result.value : undefined;
  }
  async ready() {
    return this.wc.executeJavaScript('document.readyState', true).catch(() => 'loading');
  }
  async waitReady(timeout) {
    const start = Date.now();
    while (Date.now() - start < (timeout || 30000)) {
      const state = await this.ready();
      if (state === 'complete' || state === 'interactive') return true;
      await sleep(200);
    }
    return false;
  }
  async waitFor(fnBody, timeout, interval) {
    const start = Date.now();
    while (Date.now() - start < (timeout || 20000)) {
      try {
        const v = await this.eval(fnBody);
        if (v) return v;
      } catch (e) { /* 页面可能正在跳转 */ }
      await sleep(interval || 250);
    }
    return null;
  }
  async click(x, y) {
    await this.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
    await sleep(40);
    await this.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await sleep(60);
    await this.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async key(key, code, vk, extra) {
    const base = Object.assign({ key: key, code: code, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk }, extra || {});
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyDown' }, base));
    await sleep(20);
    await this.send('Input.dispatchKeyEvent', Object.assign({ type: 'keyUp' }, base));
  }
  async insertText(text) { await this.send('Input.insertText', { text: text }); }
  async rect(selector) {
    const expr = '(function(sel){ var el=document.querySelector(sel); if(!el) return null; var r=el.getBoundingClientRect(); return {x:r.left+r.width/2, y:r.top+r.height/2, w:r.width, h:r.height}; })(' + JSON.stringify(selector) + ')';
    return this.eval(expr);
  }
  async screenshot() {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    return Buffer.from(res.data, 'base64');
  }
  async url() { return this.wc.getURL(); }
  async title() { return this.wc.getTitle(); }
}

module.exports = { Cdp };
