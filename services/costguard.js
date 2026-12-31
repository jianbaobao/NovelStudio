'use strict';

/**
 * AI 成本护栏：按月 token 用量预算，超限即拒绝发起新的 AI 调用。
 * 预算存 settings.ai.monthlyTokenBudget（0=关闭）；用量累计到 settings.ai.cost。
 * 同时按服务商累计用量，并按各服务商参考价估算费用（¥，仅供估算，非账单）。
 */

// 参考价（¥ / 每百万 token）。估算用，实际以服务商账单为准。
const PRICES = {
  deepseek:    { in: 1,  out: 2  },
  openai:      { in: 18, out: 72 },
  moonshot:    { in: 12, out: 36 },
  zhipu:       { in: 8,  out: 20 },
  siliconflow: { in: 2,  out: 6  },
};
const DEFAULT_PRICE = { in: 5, out: 10 };

function monthKey(d) {
  d = d || new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
}

function priceFor(provider) {
  const p = PRICES[(String(provider || '').toLowerCase())] || DEFAULT_PRICE;
  return { in: Number(p.in) || 0, out: Number(p.out) || 0 };
}

function estimateCost(promptTokens, completionTokens, provider) {
  const p = priceFor(provider);
  return (Number(promptTokens) || 0) / 1e6 * p.in + (Number(completionTokens) || 0) / 1e6 * p.out;
}

function createCostGuard(settings, logger) {
  function budget() { return Number((settings && settings.get && settings.get('ai.monthlyTokenBudget', 0)) || 0); }
  function load() {
    try {
      const c = (settings && settings.get && settings.get('ai.cost')) || {};
      const mk = monthKey();
      if (c.month !== mk) return { month: mk, tokens: 0, calls: 0, byProvider: {} }; // 跨月重置
      return { month: mk, tokens: Number(c.tokens) || 0, calls: Number(c.calls) || 0, byProvider: (c.byProvider && typeof c.byProvider === 'object') ? c.byProvider : {} };
    } catch (e) { return { month: monthKey(), tokens: 0, calls: 0, byProvider: {} }; }
  }
  function stats() {
    const c = load();
    const b = budget();
    let estimatedCost = 0;
    const byProvider = [];
    for (const key of Object.keys(c.byProvider || {})) {
      const p = c.byProvider[key] || {};
      const t = Number(p.tokens) || 0;
      const cost = Number(p.cost) || 0;
      estimatedCost += cost;
      byProvider.push({ provider: key, tokens: t, calls: Number(p.calls) || 0, cost: Math.round(cost * 100) / 100 });
    }
    byProvider.sort(function (a, b2) { return b2.tokens - a.tokens; });
    return {
      budget: b, used: c.tokens, calls: c.calls, remaining: Math.max(0, b - c.tokens),
      month: c.month, over: b > 0 && c.tokens >= b, enabled: b > 0,
      estimatedCost: Math.round(estimatedCost * 100) / 100, byProvider: byProvider,
    };
  }
  function check() {
    const s = stats();
    if (!s.enabled) return { ok: true };
    if (s.over) return { ok: false, error: '本月 AI 用量已达上限（' + s.used + ' / ' + s.budget + ' tokens），请调高预算或下月再试', stats: s };
    return { ok: true, stats: s };
  }
  function record(usage, provider) {
    if (!usage) return;
    const promptTokens = Number(usage.promptTokens || 0) || 0;
    const completionTokens = Number(usage.completionTokens || 0) || 0;
    const tokens = Number(usage.totalTokens || (promptTokens + completionTokens)) || 0;
    if (tokens <= 0) return;
    try {
      const c = load();
      c.tokens += tokens;
      c.calls += 1;
      if (!c.byProvider) c.byProvider = {};
      const pid = provider || usage.provider || 'unknown';
      const p = c.byProvider[pid] || { tokens: 0, calls: 0, cost: 0 };
      p.tokens += tokens;
      p.calls += 1;
      p.cost += estimateCost(promptTokens, completionTokens, pid);
      c.byProvider[pid] = p;
      if (settings && settings.patch) settings.patch({ ai: Object.assign({}, settings.get('ai') || {}, { cost: c }) });
      if (logger && logger.info) logger.info('cost', '本月已用 ' + c.tokens + ' tokens（' + c.calls + ' 次调用，服务商 ' + pid + '）');
    } catch (e) { if (logger && logger.warn) logger.warn('cost', '记录用量失败：' + e.message); }
  }
  return { check: check, record: record, stats: stats, budget: budget };
}

module.exports = { createCostGuard: createCostGuard, monthKey: monthKey, priceFor: priceFor, estimateCost: estimateCost };