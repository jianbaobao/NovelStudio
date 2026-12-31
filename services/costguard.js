'use strict';

/**
 * AI 成本护栏：按月 token 用量预算，超限即拒绝发起新的 AI 调用。
 * 预算存 settings.ai.monthlyTokenBudget（0=关闭）；用量累计到 settings.ai.cost。
 * 跨 provider 统一用 token 计量（与货币无关，避免汇率/计价差异）。
 */
function monthKey(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function createCostGuard(settings, logger) {
  function budget() { return Number((settings && settings.get && settings.get('ai.monthlyTokenBudget', 0)) || 0); }
  function load() {
    try {
      const c = (settings && settings.get && settings.get('ai.cost')) || {};
      const mk = monthKey();
      if (c.month !== mk) return { month: mk, tokens: 0, calls: 0 }; // 跨月重置
      return { month: mk, tokens: Number(c.tokens) || 0, calls: Number(c.calls) || 0 };
    } catch (e) { return { month: monthKey(), tokens: 0, calls: 0 }; }
  }
  function stats() {
    const c = load();
    const b = budget();
    return { budget: b, used: c.tokens, calls: c.calls, remaining: Math.max(0, b - c.tokens), month: c.month, over: b > 0 && c.tokens >= b, enabled: b > 0 };
  }
  function check() {
    const s = stats();
    if (!s.enabled) return { ok: true };
    if (s.over) return { ok: false, error: '本月 AI 用量已达上限（' + s.used + ' / ' + s.budget + ' tokens），请调高预算或下月再试', stats: s };
    return { ok: true, stats: s };
  }
  function record(usage) {
    if (!usage) return;
    const tokens = Number(usage.totalTokens || (usage.completionTokens || 0) + (usage.promptTokens || 0)) || 0;
    if (tokens <= 0) return;
    try {
      const c = load();
      c.tokens += tokens;
      c.calls += 1;
      if (settings && settings.patch) settings.patch({ ai: Object.assign({}, settings.get('ai') || {}, { cost: c }) });
      if (logger && logger.info) logger.info('cost', '本月已用 ' + c.tokens + ' tokens（' + c.calls + ' 次调用）');
    } catch (e) { if (logger && logger.warn) logger.warn('cost', '记录用量失败：' + e.message); }
  }
  return { check: check, record: record, stats: stats, budget: budget };
}

module.exports = { createCostGuard: createCostGuard, monthKey: monthKey };