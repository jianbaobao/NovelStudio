'use strict';

/**
 * 解析番茄「章节管理」表格里的行文本，得出平台上的最新章节序号和状态。
 * 行样例：
 *   "第3章 七秒 2774 0 审核中 2026-12-09 19:43"
 *   "第1章 尸体还是温的 2853 0 待发布 2026-12-09 18:35"
 * 纯函数，方便单测。
 */
const STATUSES = ['已发布', '审核中', '待发布', '草稿', '审核未通过', '已下架', '连载中'];

function parseRow(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return null;
  const m = t.match(/第\s*([0-9]+)\s*章/);
  if (!m) return null;
  const index = Number(m[1]);
  if (!index) return null;
  let status = '';
  for (let i = 0; i < STATUSES.length; i++) {
    if (t.indexOf(STATUSES[i]) >= 0) { status = STATUSES[i]; break; }
  }
  // 「第3章 七秒 2774 0 审核中 2026-12-09」→ 标题 = 章号后面到第一个状态/数字之前那段
  let title = t.slice(m[0].length).trim();
  const cut = title.search(/(已发布|审核中|待发布|草稿|审核未通过|已下架|\d)/);
  if (cut > 0) title = title.slice(0, cut).trim();
  return { index: index, title: title.slice(0, 40), status: status, raw: t };
}

/** 平台最新章节 + 各状态计数 */
function summarize(rows) {
  const parsed = [];
  for (let i = 0; i < (rows || []).length; i++) {
    const r = parseRow(rows[i]);
    if (r) parsed.push(r);
  }
  parsed.sort(function (a, b) { return a.index - b.index; });
  const published = parsed.filter(function (r) { return r.status === '已发布' || r.status === '审核中'; });
  const pending = parsed.filter(function (r) { return r.status === '待发布' || r.status === '草稿'; });
  return {
    rows: parsed,
    count: parsed.length,
    maxIndex: parsed.length ? parsed[parsed.length - 1].index : 0,
    publishedMax: published.length ? published[published.length - 1].index : 0,
    pendingMax: pending.length ? pending[pending.length - 1].index : 0,
    pendingCount: pending.length,
    indexes: parsed.map(function (r) { return r.index; }),
  };
}

module.exports = { parseRow: parseRow, summarize: summarize, STATUSES: STATUSES };
