'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');

const CSS = [
  '*{box-sizing:border-box;margin:0;padding:0}',
  'body{font-family:"Microsoft YaHei UI","PingFang SC","Segoe UI",sans-serif;background:#0f1117;color:#e7e9f0}',
  'a{color:#9d8cff;text-decoration:none}',
  '.wrap{max-width:1080px;margin:0 auto;padding:24px}',
  '.top{display:flex;align-items:center;justify-content:space-between;padding:14px 24px;background:#151823;border-bottom:1px solid #232838}',
  '.brand{font-weight:700;letter-spacing:.5px;display:flex;gap:10px;align-items:center}',
  '.dot{width:10px;height:10px;border-radius:50%;background:#7c5cff;box-shadow:0 0 12px #7c5cff}',
  '.card{background:#161a26;border:1px solid #242a3d;border-radius:14px;padding:20px;margin-bottom:16px}',
  'h1{font-size:22px;margin-bottom:6px}h2{font-size:16px;margin-bottom:12px;color:#b9bfd4}',
  'label{display:block;font-size:13px;color:#8b93ab;margin:12px 0 6px}',
  'input,textarea{width:100%;background:#0e1119;border:1px solid #2a3145;border-radius:10px;color:#e7e9f0;padding:10px 12px;font-size:14px;outline:none;font-family:inherit}',
  'input:focus,textarea:focus{border-color:#7c5cff;box-shadow:0 0 0 3px rgba(124,92,255,.15)}',
  'button{background:#7c5cff;color:#fff;border:0;border-radius:10px;padding:10px 18px;font-size:14px;cursor:pointer;font-family:inherit}',
  'button.ghost{background:#1e2434;color:#c7cbe0;border:1px solid #2c3348}',
  'button:disabled{opacity:.45;cursor:not-allowed}',
  '.row{display:flex;gap:12px;align-items:center}.grow{flex:1}',
  '.editor{min-height:340px;background:#0e1119;border:1px solid #2a3145;border-radius:12px;padding:16px;font-size:16px;line-height:2;outline:none;white-space:pre-wrap}',
  '.editor:focus{border-color:#7c5cff}',
  '.meta{display:flex;gap:18px;font-size:12px;color:#7b8299;margin-top:10px}',
  '.toast{position:fixed;right:24px;bottom:24px;background:#1d2233;border:1px solid #2f3750;padding:12px 18px;border-radius:10px;opacity:0;transition:.25s}',
  '.toast.on{opacity:1}',
  '.list{display:flex;flex-direction:column;gap:8px}',
  '.item{display:flex;justify-content:space-between;padding:12px 14px;background:#0e1119;border:1px solid #232a3c;border-radius:10px;font-size:14px}',
  '.tag{background:rgba(124,92,255,.15);color:#a99bff;border-radius:999px;padding:2px 10px;font-size:12px}',
  '.muted{color:#6d748c;font-size:12px}',
].join('');

function stateFile(dataDir) { return path.join(dataDir, 'mock-site-state.json'); }

class MockHost {
  constructor(logger) {
    this.logger = logger;
    this.server = null;
    this.port = 0;
    this.state = { books: [], chapters: [], events: [], typing: [] };
    this.dataDir = null;
  }

  load(dataDir) {
    this.dataDir = dataDir;
    try {
      const raw = fs.readFileSync(stateFile(dataDir), 'utf8');
      this.state = JSON.parse(raw);
    } catch (e) { /* 首次运行 */ }
    if (!this.state.books) this.state.books = [];
    if (!this.state.chapters) this.state.chapters = [];
    if (!this.state.events) this.state.events = [];
  }
  save() {
    if (!this.dataDir) return;
    try { fs.writeFileSync(stateFile(this.dataDir), JSON.stringify(this.state, null, 2), 'utf8'); } catch (e) {}
  }
  reset() {
    this.state = { books: [], chapters: [], events: [], typing: [] };
    this.save();
  }

  async start(port, dataDir) {
    this.load(dataDir);
    this.port = port || 7788;
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, '127.0.0.1', resolve);
    });
    const addr = this.server.address();
    this.port = addr.port;
    return this.url();
  }
  stop() { if (this.server) { try { this.server.close(); } catch (e) {} this.server = null; } }
  url() { return 'http://127.0.0.1:' + this.port; }

  json(res, code, data) {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  }
  html(res, body) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>墨引 · 沙盒作家助手</title><style>' + CSS + '</style></head><body>' + body + '</body></html>');
  }

  body(req) {
    return new Promise((resolve) => {
      let data = '';
      req.on('data', c => { data += c; });
      req.on('end', () => { try { resolve(JSON.parse(data || '{}')); } catch (e) { resolve({}); } });
    });
  }

  logged(req) {
    return /ns_session=/.test(req.headers.cookie || '');
  }

  handle(req, res) {
    const u = new URL(req.url, this.url());
    const p = u.pathname;
    if (p === '/api/state') return this.json(res, 200, this.state);
    if (p === '/api/reset') { this.reset(); return this.json(res, 200, { ok: true }); }
    if (p === '/api/book') return this.body(req).then(b => this.createBook(b, res));
    if (p === '/api/chapter') return this.body(req).then(b => this.saveChapter(b, res));
    if (p === '/api/typing') return this.body(req).then(b => { this.state.typing.push(b); this.save(); return this.json(res, 200, { ok: true }); });
    if (p === '/login') {
      if (req.method === 'POST') {
        res.writeHead(302, { 'Set-Cookie': 'ns_session=mock; Path=/', Location: '/author' });
        return res.end();
      }
      return this.html(res, this.loginPage());
    }
    // /fq 仿真站点不需要 cookie（浏览器用的是独立分区，避免被登录墙挡住）
    if (!this.logged(req) && p !== '/' && p.indexOf('/fq') !== 0) {
      res.writeHead(302, { Location: '/login' });
      return res.end();
    }
    // 番茄仿真站点
    if (p === '/fq' || p === '/fq/author') return this.html(res, this.fqAuthorPage());
    if (p === '/fq/create') return this.html(res, this.fqCreatePage());
    const mFqManage = p.match(/^\/fq\/main\/writer\/chapter-manage\/([\w-]+)/);
    if (mFqManage) return this.html(res, this.fqManagePage(mFqManage[1]));
    const mFqEditor = p.match(/^\/fq\/main\/writer\/book\/([\w-]+)\/chapter$/);
    if (mFqEditor) return this.html(res, this.fqEditorPage(mFqEditor[1], u.searchParams.get('index') || '1'));
    const mFqPublish = p.match(/^\/fq\/main\/writer\/book\/([\w-]+)\/publish$/);
    if (mFqPublish) return this.html(res, this.fqPublishPage(mFqPublish[1], u.searchParams.get('index') || '1'));

    if (p === '/' || p === '/author') return this.html(res, this.dashboard());
    const mBook = p.match(/^\/author\/book\/([\w-]+)$/);
    if (mBook) return this.html(res, this.bookPage(mBook[1]));
    const mEditor = p.match(/^\/author\/book\/([\w-]+)\/chapter\/new$/);
    if (mEditor) return this.html(res, this.editorPage(mEditor[1], u.searchParams.get('index') || '1'));
    res.writeHead(404); res.end('not found');
  }

  /* ---------- 番茄仿真站点（/fq/...）：结构与真实作者后台一致 ---------- */
  fqPage(title, body, script) {
    return [
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>' + title + '</title>',
      '<style>',
      'body{margin:0;background:#f5f6f8;color:#1d2129;font:14px/1.6 -apple-system,"Microsoft YaHei",sans-serif}',
      '.top{height:52px;display:flex;align-items:center;justify-content:space-between;padding:0 20px;background:#fff;border-bottom:1px solid #e5e6eb}',
      '.wrap{max-width:820px;margin:24px auto;padding:0 16px}',
      '.card{background:#fff;border-radius:8px;padding:20px;margin-bottom:16px}',
      '.item{display:flex;justify-content:space-between;align-items:center;padding:10px 0;border-bottom:1px solid #f2f3f5}',
      '.muted{color:#86909c;font-size:12px}',
      'a{color:#165dff;text-decoration:none}',
      '.arc-input{min-height:40px;padding:8px 0;font-size:20px;font-weight:600;outline:none;border-bottom:1px solid #e5e6eb}',
      '.arc-input:empty:before{content:attr(data-placeholder);color:#c9cdd4;font-weight:400}',
      '.ProseMirror{min-height:420px;padding:12px 0;outline:none;font-size:16px;line-height:1.9;white-space:pre-wrap}',
      '.ProseMirror:empty:before{content:attr(data-placeholder);color:#c9cdd4}',
      'button{background:#165dff;color:#fff;border:0;border-radius:6px;padding:8px 18px;font-size:14px;cursor:pointer}',
      'button.ghost{background:#f2f3f5;color:#1d2129}',
      '.bar{display:flex;justify-content:space-between;align-items:center;margin-top:16px}',
      '.radio{display:inline-flex;align-items:center;gap:6px;margin-right:18px;cursor:pointer}',
      '</style></head><body>',
      body,
      '<script>' + (script || '') + '</script>',
      '</body></html>',
    ].join('');
  }

  /** 建书页：字段名与真实番茄一致（书本名称 / 目标读者 / 阅读标签 / 主角名 / 作品简介） */
  fqCreatePage() {
    const opts = ['都市', '玄幻', '仙侠', '科幻', '悬疑'].map(t => '<li class="select-option">' + t + '</li>').join('');
    const script = [
      'var picked="";',
      'document.querySelectorAll(".opt").forEach(function(el){ el.onclick=function(){ picked=el.getAttribute("data-v");',
      '  document.querySelectorAll(".opt").forEach(function(x){x.classList.remove("on","checked");x.setAttribute("aria-checked","false")});',
      '  el.classList.add("on","checked"); el.setAttribute("aria-checked","true"); }; });',
      'var sv=document.getElementById("tagSelect"), box=document.getElementById("tagOptions"), tag="";',
      'sv.onclick=function(){ box.hidden=!box.hidden; };',
      'box.querySelectorAll(".select-option").forEach(function(li){ li.onclick=function(){ tag=li.textContent; sv.textContent=tag; box.hidden=true; }; });',
      'var chips=[];',
      'document.getElementById("chipOpen").onclick=function(){ document.getElementById("chipModal").hidden=false; };',
      'document.querySelectorAll(".chip").forEach(function(c){ c.onclick=function(){',
      '  var i=chips.indexOf(c.textContent); if(i>=0){chips.splice(i,1); c.classList.remove("on");} else {chips.push(c.textContent); c.classList.add("on");}',
      '  c.style.background = c.classList.contains("on") ? "#165dff" : ""; c.style.color = c.classList.contains("on") ? "#fff" : ""; }; });',
      'document.getElementById("chipOk").onclick=function(){ document.getElementById("chipModal").hidden=true;',
      '  document.getElementById("chipOpen").textContent = chips.length ? chips.join("、") : "请选择内容标签"; };',
      'document.getElementById("createNow").onclick=async function(){',
      '  var t=document.getElementById("bookName").value.trim();',
      '  if(!picked){ alert("请选择目标读者"); return; }',
      '  if(!t){ alert("请输入书本名称"); return; }',
      '  var body={title:t, synopsis:document.getElementById("desc").value.trim(),',
      '    protagonist:document.getElementById("hero").value.trim(), tags:tag, contentTags:chips.join(",")};',
      '  var r=await fetch("/api/book",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});',
      '  await r.json();',
      '  location.href="/fq/author";',
      '};',
    ].join('');
    return this.fqPage('创建作品·仿真',
      '<div class="top"><span>番茄作家助手（仿真）</span><a href="/fq/author">返回</a></div>' +
      '<div class="wrap"><div class="card"><h2>创建作品</h2>' +
      '<div class="form-item" style="margin:14px 0"><label>书本名称</label><input id="bookName" placeholder="请输入书本名称" maxlength="15"></div>' +
      '<div class="form-item" style="margin:14px 0"><label>目标读者</label><span class="opt" data-v="男频">男频</span> <span class="opt" data-v="女频">女频</span></div>' +
      '<div class="form-item" style="margin:14px 0"><label>阅读标签</label><div class="select-view" id="tagSelect" style="display:inline-block;min-width:160px;border:1px solid #e5e6eb;border-radius:6px;padding:6px 10px;cursor:pointer">请选择</div>' +
      '<ul id="tagOptions" hidden style="list-style:none;margin:6px 0;padding:0;border:1px solid #e5e6eb;border-radius:6px">' + opts + '</ul></div>' +
      '<div class="form-item" style="margin:14px 0"><label>内容标签</label>' +
      '<div class="select-view" id="chipOpen" style="display:inline-block;min-width:180px;border:1px solid #e5e6eb;border-radius:6px;padding:6px 10px;cursor:pointer">请选择内容标签</div>' +
      '<div id="chipModal" class="arco-modal" hidden style="margin-top:8px;border:1px solid #e5e6eb;border-radius:8px;padding:12px;background:#fafbfc;width:520px;min-height:220px">' +
      '<div style="margin-bottom:8px"><b>情节</b></div>' +
      '<div class="chips">' + ['打脸', '逆袭', '复仇', '扮猪吃虎'].map(t => '<span class="chip" style="display:inline-block;border:1px solid #e5e6eb;border-radius:14px;padding:4px 12px;margin:4px;cursor:pointer">' + t + '</span>').join('') + '</div>' +
      '<div style="margin:10px 0 8px"><b>人设</b></div>' +
      '<div class="chips">' + ['天才', '腹黑', '隐忍', '冷面'].map(t => '<span class="chip" style="display:inline-block;border:1px solid #e5e6eb;border-radius:14px;padding:4px 12px;margin:4px;cursor:pointer">' + t + '</span>').join('') + '</div>' +
      '<div style="margin-top:10px;text-align:right"><button id="chipOk" style="padding:6px 14px">确认</button></div>' +
      '</div></div>' +
      '<div class="form-item" style="margin:14px 0"><label>主角名</label><input id="hero" placeholder="请输入主角名" maxlength="5"></div>' +
      '<div class="form-item" style="margin:14px 0"><label>作品简介</label><textarea id="desc" rows="4" placeholder="请输入作品简介（50-500字）"></textarea></div>' +
      '<div style="margin-top:16px"><button id="createNow">立即创建</button></div>' +
      '</div></div>', script);
  }

  /** 作者后台首页：作品列表，卡片里有「章节管理」链接（真实站点就是这样） */
  fqAuthorPage() {
    const books = this.state.books.map(b => {
      const id = b.id;
      const enc = encodeURIComponent(b.title || '');
      return '<div class="item"><div><b>' + b.title + '</b><div class="muted">主角：' + (b.protagonist || '—') + '</div></div>' +
        '<a href="/fq/main/writer/chapter-manage/' + id + '&' + enc + '?type=1">章节管理</a></div>';
    }).join('') || '<div class="muted">还没有作品</div>';
    return this.fqPage('番茄作家助手·仿真',
      '<div class="top"><span>番茄作家助手（仿真）</span><span class="muted">已登录</span></div>' +
      '<div class="wrap"><div class="card"><h2>作品管理</h2>' +
      '<div style="margin:12px 0"><a href="/fq/create"><button>创建新书</button></a></div>' +
      books + '</div></div>');
  }

  /** 章节管理页：列表 + 「新建章节」 */
  fqManagePage(id) {
    const book = this.state.books.find(b => b.id === id);
    const chs = this.state.chapters.filter(c => c.bookId === id).sort((a, b) => a.index - b.index);
    const list = chs.map(c => '<div class="item"><div><b>第' + c.index + '章 ' + (c.title || '') + '</b>' +
      '<div class="muted">' + (c.words || 0) + ' 字 · ' + (c.status === 'published' ? '已发布' : '草稿') + '</div></div></div>').join('')
      || '<div class="muted">还没有章节</div>';
    const next = chs.length ? Math.max.apply(null, chs.map(c => c.index)) + 1 : 1;
    return this.fqPage('章节管理·仿真',
      '<div class="top"><span>番茄作家助手（仿真）</span><a href="/fq/author">作品管理</a></div>' +
      '<div class="wrap"><div class="card"><h2>' + (book ? book.title : '未找到作品') + '</h2>' +
      '<div style="margin:12px 0"><a href="/fq/main/writer/book/' + id + '/chapter?index=' + next + '"><button id="newChapterBtn">新建章节</button></a></div>' +
      '</div><div class="card"><h3>章节列表</h3>' + list + '</div></div>');
  }

  /** 章节编辑页：标题/正文都是 contenteditable，右上角「下一步」，底部「保存中…/已保存」 */
  fqEditorPage(id, index) {
    const book = this.state.books.find(b => b.id === id);
    const script = [
      'var st=document.getElementById("saveState"); var t=null;',
      'function markSaving(){ st.textContent="保存中…"; clearTimeout(t); t=setTimeout(function(){ st.textContent="已保存"; },900); }',
      'var ed=document.getElementById("body");',
      'ed.addEventListener("input", markSaving);',
      'var tt=document.getElementById("title");',
      'tt.addEventListener("input", markSaving);',
      'document.getElementById("next").onclick=function(){',
      '  sessionStorage.setItem("fqTitle", tt.innerText||"");',
      '  sessionStorage.setItem("fqBody", ed.innerText||"");',
      '  location.href="/fq/main/writer/book/' + id + '/publish?index=' + index + '";',
      '};',
    ].join('');
    return this.fqPage('写章节·仿真',
      '<div class="top"><span>番茄作家助手（仿真）</span><span class="muted">' + (book ? book.title : '') + '</span>' +
      '<button id="next">下一步</button></div>' +
      '<div class="wrap"><div class="card">' +
      '<div class="arc-input" id="title" contenteditable="true" data-placeholder="第 ' + index + ' 章 请输入标题"></div>' +
      '<div class="ProseMirror" id="body" contenteditable="true" data-placeholder="请输入正文"></div>' +
      '<div class="bar"><span class="muted" id="saveState">已保存</span></div>' +
      '</div></div>', script);
  }

  /** 发布设置页：选「立即发布」再点「发布」 */
  fqPublishPage(id, index) {
    const script = [
      'var picked=false;',
      'document.getElementById("immediate").onclick=function(){ picked=true; this.classList.add("on"); };',
      'document.getElementById("pub").onclick=async function(){',
      '  if(!picked){ document.getElementById("tip").textContent="请先选择发布方式"; return; }',
      '  var body={bookId:' + JSON.stringify(id) + ',index:' + Number(index) + ',title:sessionStorage.getItem("fqTitle")||"",',
      '    content:sessionStorage.getItem("fqBody")||"",status:"published"};',
      '  var r=await fetch("/api/chapter",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});',
      '  await r.json();',
      '  location.href="/fq/main/writer/chapter-manage/' + id + '?type=1&ok=1";',
      '};',
    ].join('');
    return this.fqPage('发布设置·仿真',
      '<div class="top"><span>番茄作家助手（仿真）</span><span>发布设置</span></div>' +
      '<div class="wrap"><div class="card"><h3>发布方式</h3>' +
      '<div style="margin:14px 0"><span class="radio" id="immediate">立即发布</span><span class="radio">定时发布</span></div>' +
      '<div class="muted" id="tip"></div>' +
      '<div class="bar"><button class="ghost">取消</button><button id="pub">发布</button></div>' +
      '</div></div>', script);
  }

  createBook(b, res) {
    const book = {
      id: 'bk' + Date.now().toString(36),
      title: b.title || '未命名作品',
      synopsis: b.synopsis || '',
      protagonist: b.protagonist || '',
      tags: b.tags || '',
      contentTags: b.contentTags || '',
      createdAt: Date.now(),
    };
    this.state.books.push(book);
    this.state.events.push({ type: 'book.created', bookId: book.id, title: book.title, at: Date.now() });
    this.save();
    return this.json(res, 200, book);
  }

  saveChapter(b, res) {
    const ch = {
      id: 'ch' + Date.now().toString(36),
      bookId: b.bookId,
      index: Number(b.index) || 1,
      title: b.title || '',
      content: b.content || '',
      words: (b.content || '').replace(/\s/g, '').length,
      status: b.status || 'published',
      at: Date.now(),
    };
    const existing = this.state.chapters.findIndex(c => c.bookId === ch.bookId && c.index === ch.index);
    if (existing >= 0) this.state.chapters[existing] = ch;
    else this.state.chapters.push(ch);
    this.state.events.push({ type: 'chapter.published', bookId: ch.bookId, index: ch.index, words: ch.words, at: Date.now() });
    this.save();
    return this.json(res, 200, { ok: true, chapter: ch });
  }

  loginPage() {
    return [
      '<div class="top"><div class="brand"><span class="dot"></span>墨引 · 沙盒作家助手</div><span class="muted">模拟番茄 / 七猫 作者后台</span></div>',
      '<div class="wrap" style="max-width:420px;margin-top:8vh">',
      '<div class="card"><h1>作者登录</h1><p class="muted">这是本地演练环境，任意账号即可登录，用于验证自动发布链路。</p>',
      '<form method="post" action="/login">',
      '<label>账号</label><input name="user" placeholder="请输入作者账号" id="ns-user">',
      '<label>密码</label><input name="pass" type="password" placeholder="请输入密码" id="ns-pass">',
      '<div style="margin-top:18px"><button type="submit" style="width:100%">登录作家助手</button></div>',
      '</form></div></div>',
    ].join('');
  }

  dashboard() {
    const books = this.state.books.map(b => {
      const chs = this.state.chapters.filter(c => c.bookId === b.id);
      return '<div class="item"><div><b>' + b.title + '</b> <span class="tag">' + (b.tags || '未分类') + '</span>' +
        '<div class="muted">主角：' + (b.protagonist || '—') + ' · 已发布 ' + chs.length + ' 章</div></div>' +
        '<a href="/author/book/' + b.id + '" target="_blank">章节管理</a></div>';
    }).join('') || '<div class="muted">暂无作品，请先创建。</div>';
    return [
      '<div class="top"><div class="brand"><span class="dot"></span>墨引 · 沙盒作家助手</div><span class="muted">已登录</span></div>',
      // 和真实站点一致：默认只看到作品列表，点「创建作品」才展开表单
      '<div class="wrap"><div class="card"><h2 style="display:flex;align-items:center;justify-content:space-between">我的作品' +
        '<button id="newBookEntry" style="width:auto;padding:6px 14px;font-size:13px">创建作品</button></h2>' +
        '<div class="list" id="bookList">' + books + '</div></div>',
      '<div class="card" id="createPanel" style="display:none"><h2>新建作品</h2>',
      '<label>作品名称</label><input id="bookName" placeholder="请输入作品名称">',
      '<label>作品简介</label><textarea id="synopsis" rows="3" placeholder="请输入作品简介"></textarea>',
      '<label>主角</label><input id="protagonist" placeholder="请输入主角">',
      '<label>标签</label><input id="tags" placeholder="请输入标签，用逗号分隔">',
      '<div style="margin-top:16px"><button id="createBook">创建作品</button></div></div>',
      '<script>',
      'document.getElementById("newBookEntry").onclick=function(){ document.getElementById("createPanel").style.display="block"; };',
      'document.getElementById("createBook").onclick=async function(){',
      ' var b={title:document.getElementById("bookName").value,synopsis:document.getElementById("synopsis").value,protagonist:document.getElementById("protagonist").value,tags:document.getElementById("tags").value};',
      ' if(!b.title){alert("请填写作品名称");return;}',
      ' var r=await fetch("/api/book",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(b)});',
      ' var j=await r.json(); location.href="/author/book/"+j.id;',
      '};',
      '</script></div>',
    ].join('');
  }

  bookPage(id) {
    const book = this.state.books.find(b => b.id === id);
    if (!book) return '<div class="wrap">作品不存在</div>';
    const chs = this.state.chapters.filter(c => c.bookId === id).sort((a, b) => a.index - b.index);
    const list = chs.map(c => '<div class="item"><div><b>第' + c.index + '章 ' + c.title + '</b><div class="muted">' + c.words + ' 字 · ' + new Date(c.at).toLocaleString('zh-CN') + '</div></div><span class="tag">' + c.status + '</span></div>').join('') || '<div class="muted">还没有章节</div>';
    const next = chs.length ? Math.max.apply(null, chs.map(c => c.index)) + 1 : 1;
    return [
      '<div class="top"><div class="brand"><span class="dot"></span>墨引 · 沙盒作家助手</div><a href="/author">返回作品列表</a></div>',
      '<div class="wrap"><div class="card"><h1>' + book.title + '</h1>',
      '<p class="muted">' + (book.synopsis || '') + '</p>',
      '<div style="margin-top:16px"><a href="/author/book/' + id + '/chapter/new?index=' + next + '"><button id="newChapter">新建章节</button></a></div></div>',
      '<div class="card"><h2>章节列表</h2><div class="list">' + list + '</div></div></div>',
    ].join('');
  }

  editorPage(id, index) {
    const book = this.state.books.find(b => b.id === id);
    const bookTitle = book ? book.title : '未知作品';
    return [
      '<div class="top"><div class="brand"><span class="dot"></span>墨引 · 沙盒作家助手</div><span class="muted">' + bookTitle + '</span></div>',
      '<div class="wrap">',
      '<div class="card"><div class="row"><div class="grow"><label>章节号</label><input id="chapterIndex" value="' + index + '" readonly></div>',
      '<div style="flex:2"><label>章节名</label><input id="chapterTitle" placeholder="请输入章节名"></div></div>',
      '<label>正文</label>',
      '<div class="editor" id="content" contenteditable="true" data-placeholder="请输入正文"></div>',
      '<div class="meta"><span>字数：<b id="wordCount">0</b></span><span>输入事件：<b id="evCount">0</b></span><span>最近击键间隔：<b id="cps">—</b></span></div>',
      '<div class="row" style="margin-top:16px"><button id="publish" disabled>发布章节</button><button id="saveDraft" class="ghost">保存草稿</button><span class="muted" id="hint">正文不少于 50 字才能发布</span></div>',
      '</div></div>',
      '<div class="toast" id="toast"></div>',
      '<script>',
      'var evCount=0,lastT=0,gaps=[];',
      'var content=document.getElementById("content");',
      'var wc=document.getElementById("wordCount");',
      'function upd(){ var t=content.innerText||""; var n=t.replace(/\\s/g,"").length; wc.textContent=n; document.getElementById("publish").disabled=n<50; }',
      'content.addEventListener("input",function(){ evCount++; var now=performance.now(); if(lastT) gaps.push(now-lastT); lastT=now;',
      '  document.getElementById("evCount").textContent=evCount;',
      '  if(gaps.length>3){ var avg=gaps.slice(-12).reduce(function(a,b){return a+b},0)/Math.min(12,gaps.length); document.getElementById("cps").textContent=Math.round(avg)+"ms"; }',
      '  upd(); });',
      'document.getElementById("publish").onclick=async function(){',
      ' var body={bookId:' + JSON.stringify(id) + ',index:Number(document.getElementById("chapterIndex").value),title:document.getElementById("chapterTitle").value,content:content.innerText,status:"published"};',
      ' var r=await fetch("/api/chapter",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});',
      ' await r.json();',
      ' var t=document.getElementById("toast"); t.textContent="第"+body.index+"章《"+body.title+"》发布成功"; t.classList.add("on");',
      ' setTimeout(function(){t.classList.remove("on")},2600);',
      ' window.__nsPublished=true; window.__nsLastChapter=body;',
      ' setTimeout(function(){ location.href="/author/book/"+body.bookId; }, 400);',
      '};',
      'document.getElementById("saveDraft").onclick=function(){ var t=document.getElementById("toast"); t.textContent="草稿已保存"; t.classList.add("on"); setTimeout(function(){t.classList.remove("on")},1800); };',
      '</script>',
    ].join('');
  }
}

module.exports = { MockHost };
