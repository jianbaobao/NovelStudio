'use strict';

/**
 * 看门狗：靠「进展签名」判断任务是不是卡住了。
 * 只要签名变了就说明还在动，长时间不变就升级处理：
 *   第 1 次 → recover（让上层做一次自愈，比如回章节页重新进）
 *   第 2 次 → abort（本章/本单判失败，交给重试或人工）
 * 纯逻辑、注入时钟，方便单测。
 */
class Watchdog {
  constructor(opts) {
    opts = opts || {};
    this.stallMs = Number(opts.stallMs) > 0 ? Number(opts.stallMs) : 180000;
    this.maxStrikes = Number(opts.maxStrikes) > 0 ? Number(opts.maxStrikes) : 2;
    this.now = typeof opts.now === 'function' ? opts.now : Date.now;
    this.lastSig = null;
    this.lastAt = this.now();
    this.strikes = 0;
    this.label = opts.label || '任务';
  }

  /** 有进展就喂一口；返回是否算「有变化」 */
  beat(sig) {
    const s = String(sig === undefined || sig === null ? '' : sig);
    if (s === this.lastSig) return false;
    this.lastSig = s;
    this.lastAt = this.now();
    this.strikes = 0;
    return true;
  }

  idleMs() { return this.now() - this.lastAt; }

  /**
   * 周期调用：返回 { action, idleMs, strikes, message }
   * action: 'none' | 'recover' | 'abort'
   */
  check() {
    const idle = this.idleMs();
    if (idle < this.stallMs) return { action: 'none', idleMs: idle, strikes: this.strikes, message: '' };
    this.strikes += 1;
    this.lastAt = this.now();
    if (this.strikes >= this.maxStrikes) {
      return {
        action: 'abort',
        idleMs: idle,
        strikes: this.strikes,
        message: this.label + '已经 ' + Math.round(idle / 1000) + ' 秒没有任何进展（看门狗第 ' + this.strikes + ' 次警告）',
      };
    }
    return {
      action: 'recover',
      idleMs: idle,
      strikes: this.strikes,
      message: this.label + '已经 ' + Math.round(idle / 1000) + ' 秒没有进展，看门狗正在尝试自愈',
    };
  }

  reset() {
    this.lastSig = null;
    this.lastAt = this.now();
    this.strikes = 0;
  }
}

module.exports = { Watchdog: Watchdog };
