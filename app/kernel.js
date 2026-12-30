'use strict';
const { newId } = require('./util/core.js');

/**
 * 内核：能力注册表 + 调用与审批 + 简单事件总线。
 * 所有对外能力都先注册到这里，agent / UI / 文档均从 list() 读取清单。
 */
class Kernel {
  constructor({ settings, logger, version } = {}) {
    this.settings = settings || null;
    this.logger = logger || null;
    this.version = version || null;
    // 服务后置注入：settings/logger/ai/projects/browser/runner/knowledge/training
    this.ctx = {};
    this.approvals = [];
    this._caps = new Map();
    this._listeners = new Map();
    this._approvalWaiters = new Map();
    this.disposed = false;
  }

  /** 注册能力；重复 id 抛错 */
  register(cap) {
    if (this.disposed) throw new Error('内核已释放，不能再注册能力');
    if (!cap || typeof cap.id !== 'string' || !cap.id) {
      throw new Error('能力缺少 id');
    }
    if (this._caps.has(cap.id)) {
      throw new Error('重复的能力 id：' + cap.id);
    }
    if (typeof cap.run !== 'function') {
      throw new Error('能力必须提供 run 函数：' + cap.id);
    }
    const c = {
      id: cap.id,
      group: cap.group || 'default',
      title: cap.title || '',
      desc: cap.desc || '',
      params: cap.params && typeof cap.params === 'object' ? cap.params : { type: 'object', properties: {}, additionalProperties: true },
      danger: cap.danger === 'approve' ? 'approve' : 'safe',
      tags: Array.isArray(cap.tags) ? cap.tags.slice() : [],
      run: cap.run,
    };
    this._caps.set(cap.id, c);
    return c;
  }

  /** 返回清单数组（不含 run 函数），group 可选过滤 */
  list(group) {
    const out = [];
    for (const cap of this._caps.values()) {
      if (group !== undefined && cap.group !== group) continue;
      out.push({
        id: cap.id,
        group: cap.group,
        title: cap.title,
        desc: cap.desc,
        params: cap.params,
        danger: cap.danger,
        tags: cap.tags,
      });
    }
    return out;
  }

  get(id) {
    return this._caps.get(id) || null;
  }

  _ensureNotDisposed() {
    if (this.disposed) throw new Error('内核已释放');
  }

  /**
   * 调用能力。
   * danger==='approve' 时先建审批并等待裁决；未批准则抛 '用户拒绝了该操作'。
   * onEvent 会被包一层，同时 emit('kernel:progress', {...})。
   */
  async call(id, args, opts = {}) {
    this._ensureNotDisposed();
    const cap = this._caps.get(id);
    if (!cap) throw new Error('未知能力：' + id);
    if (opts.signal && opts.signal.aborted) throw new Error('已取消');

    if (cap.danger === 'approve') {
      const approval = {
        id: newId('approval'),
        capId: id,
        args: args || {},
        at: Date.now(),
        status: 'pending',
      };
      this.approvals.unshift(approval);
      this.emit('kernel:approval', approval);

      const decided = await new Promise((resolve, reject) => {
        this._approvalWaiters.set(approval.id, { resolve, reject });
        const onAbort = () => {
          this._approvalWaiters.delete(approval.id);
          reject(new Error('已取消'));
        };
        if (opts.signal) {
          if (opts.signal.aborted) { onAbort(); }
          else opts.signal.addEventListener('abort', onAbort, { once: true });
        }
      });
      if (decided !== true) throw new Error('用户拒绝了该操作');
    }

    const h = (event) => {
      if (event == null) return;
      if (opts.onEvent) opts.onEvent(event);
      const payload = typeof event === 'object'
        ? Object.assign({ capId: id }, event)
        : { capId: id, text: String(event) };
      this.emit('kernel:progress', payload);
    };

    return cap.run(this.ctx, args || {}, h);
  }

  /** 裁决一个待处理审批：approved=true 继续执行，false 抛出拒绝错误 */
  resolveApproval(approvalId, approved, note) {
    const idx = this.approvals.findIndex((a) => a.id === approvalId);
    if (idx < 0) throw new Error('未找到审批：' + approvalId);
    const a = this.approvals[idx];
    a.status = approved ? 'approved' : 'rejected';
    a.note = note || '';
    a.resolvedAt = Date.now();

    const w = this._approvalWaiters.get(approvalId);
    if (w) {
      this._approvalWaiters.delete(approvalId);
      if (approved) w.resolve(true);
      else w.reject(new Error('用户拒绝了该操作'));
    }
    this.emit('kernel:approval:resolved', { approvalId, approved, note: a.note });
    return a;
  }

  on(ch, fn) {
    if (typeof fn !== 'function') throw new Error('监听器必须是函数：' + ch);
    let s = this._listeners.get(ch);
    if (!s) { s = new Set(); this._listeners.set(ch, s); }
    s.add(fn);
    return () => { s.delete(fn); };
  }

  emit(ch, payload) {
    const s = this._listeners.get(ch);
    if (!s) return;
    for (const fn of s) {
      try { fn(payload); } catch (e) {
        if (this.logger) this.logger.warn('kernel:emit', String(e && e.message ? e.message : e));
      }
    }
  }

  dispose() {
    this.disposed = true;
    for (const [, s] of this._listeners) s.clear();
    this._listeners.clear();
    for (const w of this._approvalWaiters.values()) {
      try { w.reject(new Error('内核已释放')); } catch (e) {}
    }
    this._approvalWaiters.clear();
    this.approvals.length = 0;
    this.ctx = {};
  }
}

module.exports = Kernel;
module.exports.Kernel = Kernel;
