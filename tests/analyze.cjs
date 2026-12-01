'use strict';
// 一次性页面分析：electron . --analyze <url> [--analyze-site fanqie]
const fs = require('fs');
const path = require('path');

async function runAnalyze(opts) {
  const { app, ctx, browser } = opts;
  const url = opts.url;
  const site = opts.site || 'fanqie';
  const { DUMP_SCRIPT } = require('../app/debug/dump.js');
  const tab = browser.create({ url: url, site: site, title: '分析' });
  await new Promise(function (r) { setTimeout(r, 12000); });
  const wc = tab.view.webContents;
  const dump = await wc.executeJavaScript(DUMP_SCRIPT);
  const dir = path.join(ctx.dir, 'probe');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'analyze-' + Date.now() + '.json');
  fs.writeFileSync(file, JSON.stringify({ url: wc.getURL(), site: site, dump: dump }, null, 2));
  let png = '';
  try {
    const img = await wc.capturePage();
    png = file.replace(/\.json$/, '.png');
    fs.writeFileSync(png, img.toPNG());
  } catch (e) {}
  console.log('ANALYZE_FILE ' + file);
  setTimeout(function () { app.exit(0); }, 300);
  return { file: file, png: png };
}

module.exports = { runAnalyze: runAnalyze };