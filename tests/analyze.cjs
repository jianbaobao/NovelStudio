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

  // 可选：分析完再按文案点一次，然后导出第二份结构（用于看「点进去之后」的页面）
  const clickText = process.env.NS_ANALYZE_CLICK;
  if (clickText) {
    const hit = await wc.executeJavaScript('(function(t){' +
      'var ns=document.querySelectorAll("a,button,[role=button],span,div");' +
      'for(var i=0;i<ns.length;i++){var el=ns[i];' +
      'var tx=(el.textContent||"").replace(/\s+/g," ").trim();' +
      'if(tx!==t) continue; var r=el.getBoundingClientRect(); if(r.width<8||r.height<8) continue;' +
      'return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2)};} return null;})(' + JSON.stringify(clickText) + ')').catch(function () { return null; });
    if (hit) {
      wc.sendInputEvent({ type: 'mouseMove', x: hit.x, y: hit.y });
      await new Promise(function (r) { setTimeout(r, 60); });
      wc.sendInputEvent({ type: 'mouseDown', x: hit.x, y: hit.y, button: 'left', clickCount: 1 });
      await new Promise(function (r) { setTimeout(r, 60); });
      wc.sendInputEvent({ type: 'mouseUp', x: hit.x, y: hit.y, button: 'left', clickCount: 1 });
      await new Promise(function (r) { setTimeout(r, 4000); });
      const dump2 = await wc.executeJavaScript(DUMP_SCRIPT).catch(function () { return null; });
      const file2 = path.join(dir, 'analyze-' + Date.now() + '-after.json');
      fs.writeFileSync(file2, JSON.stringify({ url: wc.getURL(), click: clickText, dump: dump2 }, null, 2));
      console.log('ANALYZE_AFTER ' + file2);
      try {
        const img2 = await wc.capturePage();
        fs.writeFileSync(file2.replace(/\.json$/, '.png'), img2.toPNG());
      } catch (e) {}
    } else {
      console.log('ANALYZE_CLICK_NOT_FOUND ' + clickText);
    }
  }
  setTimeout(function () { app.exit(0); }, 300);
  return { file: file, png: png };
}

module.exports = { runAnalyze: runAnalyze };