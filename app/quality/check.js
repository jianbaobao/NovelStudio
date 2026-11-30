'use strict';
const { allWords } = require('./words.js');

const WEIGHTS = { high: 25, mid: 8, low: 2 };

function snippet(text, index, len) {
  const from = Math.max(0, index - 12);
  const to = Math.min(text.length, index + len + 12);
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '');
}

function lineOf(text, index) {
  return text.slice(0, index).split('\n').length;
}

/** 敏感词扫描（长词优先，命中后跳过其长度，避免「制毒」里再报「制毒」子串） */
function scanWords(text, limit) {
  const issues = [];
  const taken = new Array(text.length).fill(false);
  const words = allWords();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    let from = 0;
    for (;;) {
      const idx = text.indexOf(w.word, from);
      if (idx < 0) break;
      let overlap = false;
      for (let k = idx; k < idx + w.word.length; k++) if (taken[k]) { overlap = true; break; }
      if (!overlap) {
        for (let k = idx; k < idx + w.word.length; k++) taken[k] = true;
        issues.push({
          level: w.level,
          code: 'word',
          title: w.label + '词：' + w.word,
          message: '第 ' + lineOf(text, idx) + ' 行附近出现「' + w.word + '」，发布到公开平台可能被判违规',
          index: idx,
          snippet: snippet(text, idx, w.word.length),
        });
        if (limit && issues.length >= limit) return issues;
      }
      from = idx + w.word.length;
    }
  }
  return issues;
}

/** 联系方式 / 外链（平台明令禁止正文里导流） */
function scanContacts(text) {
  const issues = [];
  const pats = [
    { re: /1[3-9]\d{9}/g, title: '疑似手机号' },
    { re: /[Qq]{2}\s*[:：]?\s*\d{5,12}/g, title: '疑似 QQ 号' },
    { re: /(微信|weixin|VX|vx|wx)\s*[:：]?\s*[A-Za-z0-9_-]{5,}/g, title: '疑似微信号' },
    { re: /https?:\/\/[^\s）)]+|www\.[A-Za-z0-9.-]+/g, title: '正文里的网址' },
    { re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, title: '邮箱地址' },
  ];
  pats.forEach(function (p) {
    let m;
    let guard = 0;
    while ((m = p.re.exec(text)) && guard++ < 30) {
      issues.push({
        level: 'low',
        code: 'contact',
        title: p.title,
        message: '第 ' + lineOf(text, m.index) + ' 行：正文里出现联系方式或外链，多数平台会直接拒审',
        index: m.index,
        snippet: snippet(text, m.index, m[0].length),
      });
    }
  });
  return issues;
}

/** 排版与标点 */
function scanFormat(text) {
  const issues = [];
  const rules = [
    { re: /[!！]{3,}/g, title: '连续感叹号', message: '连续 3 个以上感叹号，读起来像刷屏，建议收敛' },
    { re: /[?？]{3,}/g, title: '连续问号', message: '连续 3 个以上问号，建议改成正常标点' },
    { re: /\.{6,}|。{6,}/g, title: '省略号不规范', message: '省略号建议用「……」，不要用一长串句点' },
    { re: /[ \t]{2,}/g, title: '多余空格', message: '出现连续空格，可能是复制粘贴残留' },
  ];
  rules.forEach(function (r) {
    let m;
    let guard = 0;
    while ((m = r.re.exec(text)) && guard++ < 20) {
      issues.push({
        level: 'low',
        code: 'format',
        title: r.title,
        message: '第 ' + lineOf(text, m.index) + ' 行：' + r.message,
        index: m.index,
        snippet: snippet(text, m.index, m[0].length),
      });
    }
  });
  const quotes = (text.match(/[“”]/g) || []).length;
  if (quotes % 2 !== 0) {
    issues.push({ level: 'low', code: 'format', title: '引号可能没闭合', message: '中文引号数量是奇数，检查是不是漏了后引号', index: 0, snippet: '' });
  }
  return issues;
}

/** 重复段落（复制粘贴残留） */
function scanRepeats(text) {
  const issues = [];
  const paras = text.split(/\n+/).map(function (s) { return s.trim(); }).filter(function (s) { return s.length >= 30; });
  const seen = new Map();
  paras.forEach(function (p, i) {
    if (seen.has(p)) {
      issues.push({
        level: 'mid',
        code: 'repeat',
        title: '段落重复',
        message: '第 ' + i + ' 段与前面某段完全相同（' + p.length + ' 字），像是复制粘贴留下的',
        index: text.indexOf(p),
        snippet: p.slice(0, 40) + '…',
      });
    } else {
      seen.set(p, i);
    }
  });
  return issues;
}

function countWords(text) {
  return String(text || '').replace(/\s/g, '').length;
}

/**
 * 章节体检
 * @param {{content:string, title?:string, minWords?:number, maxTitle?:number}} input
 */
function checkChapter(input) {
  const content = String((input && input.content) || '');
  const title = String((input && input.title) || '');
  const minWords = (input && input.minWords) || 1500;
  const maxTitle = (input && input.maxTitle) || 40;
  const words = countWords(content);

  let issues = [];
  issues = issues.concat(scanWords(content, 60));
  issues = issues.concat(scanContacts(content));
  issues = issues.concat(scanFormat(content));
  issues = issues.concat(scanRepeats(content));

  if (words === 0) {
    issues.push({ level: 'high', code: 'empty', title: '正文为空', message: '这一章还没有正文内容', index: 0, snippet: '' });
  } else if (words < minWords) {
    issues.push({
      level: 'low', code: 'length', title: '字数偏少',
      message: '正文 ' + words + ' 字，低于建议的 ' + minWords + ' 字，部分平台会限制曝光',
      index: 0, snippet: '',
    });
  }
  if (title && countWords(title) > maxTitle) {
    issues.push({
      level: 'low', code: 'title', title: '章节标题过长',
      message: '标题 ' + countWords(title) + ' 字，建议控制在 ' + maxTitle + ' 字以内',
      index: 0, snippet: title,
    });
  }

  issues.sort(function (a, b) { return (a.index || 0) - (b.index || 0); });
  const counts = { high: 0, mid: 0, low: 0 };
  issues.forEach(function (i) { counts[i.level] = (counts[i.level] || 0) + 1; });
  let score = 100 - counts.high * WEIGHTS.high - counts.mid * WEIGHTS.mid - counts.low * WEIGHTS.low;
  score = Math.max(0, Math.min(100, score));

  return {
    words: words,
    score: score,
    counts: counts,
    issues: issues,
    level: counts.high ? 'high' : counts.mid ? 'mid' : counts.low ? 'low' : 'ok',
    summary: counts.high
      ? ('发现 ' + counts.high + ' 处红线问题，建议改完再发')
      : counts.mid
        ? ('有 ' + counts.mid + ' 处风险表述，发布前建议再确认')
        : counts.low
          ? ('有 ' + counts.low + ' 处小问题，不影响发布')
          : '没发现问题，可以发布',
  };
}

module.exports = { checkChapter: checkChapter, scanWords: scanWords, scanContacts: scanContacts, scanFormat: scanFormat, scanRepeats: scanRepeats, countWords: countWords };
