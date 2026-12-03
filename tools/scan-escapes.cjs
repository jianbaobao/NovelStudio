'use strict';
// 扫描源码：单引号字符串里的正则转义是否少写了一层反斜杠。
// 判定：在字符串字面量中，某个字母前的连续反斜杠数量为奇数 → 运行时只拿到 1 个反斜杠，
// 于是 /\s/ 会变成 /s/（只删字母 s）。数量为偶数 = 已正确双写。
const fs = require('fs');
const path = require('path');
const ROOT = process.argv[2] || path.join(__dirname, '..', 'app');
const LETTERS = ['s', 'd', 'w', 'S', 'D', 'W', 'p', 'P'];
const files = [];
(function walk(d) {
  for (const f of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.js$/.test(f.name)) files.push(p);
  }
})(ROOT);

let total = 0;
for (const f of files) {
  const raw = fs.readFileSync(f, 'utf8').split('\n');
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i];
    let inStr = false;
    let lit = '';
    const lits = [];
    for (let k = 0; k < line.length; k++) {
      const c = line[k];
      if (c === '\\' && inStr) { lit += c + (line[k + 1] || ''); k++; continue; }
      if (c === "'") {
        if (inStr) { lits.push(lit); lit = ''; }
        inStr = !inStr;
        continue;
      }
      if (inStr) lit += c;
    }
    for (const s of lits) {
      let bad = '';
      for (const ch of LETTERS) {
        let idx = -1;
        while ((idx = s.indexOf(ch, idx + 1)) >= 0) {
          let n = 0;
          let p = idx - 1;
          while (p >= 0 && s[p] === '\\') { n++; p--; }
          if (n > 0 && n % 2 === 1) { bad = '\\' + ch; break; }
        }
        if (bad) break;
      }
      if (bad) {
        console.log(path.relative(ROOT, f) + ':' + (i + 1) + '  ' + bad + '  →  ' + s.trim().slice(0, 60));
        total++;
      }
    }
  }
}
console.log('--- 可疑处 ' + total + ' 条');
