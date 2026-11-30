'use strict';
const $ = (s, r) => (r || document).querySelector(s);
const $$ = (s, r) => Array.from((r || document).querySelectorAll(s));
const state = {
  docs: [], filter: { category: '', tag: '' }, active: null, hits: [], stats: null, dupIds: [],
  mode: 'training', kb: { roots: [], stats: null, files: [], hits: [], active: null },
};

// 编码标识 → 界面文案（与 app/util/textfile.js 的 ENCODING_LABELS 保持一致）
const ENC_LABELS = { 'utf-8': 'UTF-8', 'utf-16le': 'UTF-16LE', 'utf-16be': 'UTF-16BE', gb18030: 'GB18030', gbk: 'GBK' };
function encLabel(d) {
  if (!d) return '';
  if (d.encodingLabel) return d.encodingLabel;
  const key = String(d.encoding || '').toLowerCase();
  return ENC_LABELS[key] || '';
}

function toast(text, kind) {
  const wrap = $('#toastWrap');
  const el = document.createElement('div');
  el.className = 'toast ' + (kind || '');
  el.textContent = text;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 2800);
}
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
async function invoke(ch, p) {
  const r = await window.api.invoke(ch, p);
  if (!r || r.ok === false) throw new Error((r && r.error) || '调用失败');
  return r.data;
}

/**
 * 汇总一次导入的结果：区分新入库与「内容重复已跳过」。
 * 重复项的 docId 记到 state.dupIds，列表行与详情面板据此显示提示。
 */
function reportImport(docs, verb) {
  const list = Array.isArray(docs) ? docs : [];
  const dup = list.filter(d => d && d.duplicated);
  const fresh = list.filter(d => d && !d.duplicated);
  state.dupIds = dup.map(d => d.id).filter(Boolean);
  if (!list.length) { toast(verb + '：没有读到任何素材', 'err'); return { fresh: 0, dup: 0 }; }
  if (dup.length && !fresh.length) toast(dup.length + ' 篇与已有素材重复，已跳过', 'warn');
  else if (dup.length) toast('已' + verb + ' ' + fresh.length + ' 篇，另 ' + dup.length + ' 篇重复已跳过', 'ok');
  else toast('已' + verb + ' ' + fresh.length + ' 篇', 'ok');
  return { fresh: fresh.length, dup: dup.length };
}

function importStatusText(r) {
  if (!r || !r.fresh && !r.dup) return '就绪';
  if (!r.fresh) return '跳过 ' + r.dup + ' 篇重复素材';
  return '已导入 ' + r.fresh + ' 篇' + (r.dup ? '（跳过 ' + r.dup + ' 篇重复）' : '');
}

/* ---------------- 知识库（只读挂载） ---------------- */
async function loadKb() {
  try {
    state.kb.roots = await invoke('kb:roots');
    state.kb.stats = await invoke('kb:stats');
  } catch (e) {
    state.kb.roots = [];
    state.kb.stats = null;
  }
  renderKbRoots();
  const st = state.kb.stats || { files: 0 };
  const hint = $('#kbHint');
  if (hint) hint.textContent = st.files ? (st.files + ' 个文件 · ' + Math.round((st.chars || 0) / 10000) + ' 万字') : '未建索引';
}

function renderKbRoots() {
  const box = $('#kbRoots');
  if (!box) return;
  const roots = state.kb.roots || [];
  if (!roots.length) {
    box.innerHTML = '<div class="muted" style="font-size:11px;line-height:1.75">未挂载。点「挂载目录」选一个知识库根目录，只读索引，不改动原文件。</div>';
    return;
  }
  box.innerHTML = roots.map(function (r) {
    return '<div class="kb-root" data-id="' + r.id + '">' +
      '<button class="kb-del" data-del="' + r.id + '">移除</button>' +
      '<b>' + esc(r.name) + '</b><span>' + esc(r.path) + '</span>' +
      '<span>' + (r.fileCount || 0) + ' 个文件' + (r.addedAt ? ' · ' + new Date(r.addedAt).toLocaleDateString('zh-CN') : '') + '</span></div>';
  }).join('');
  $$('#kbRoots .kb-del').forEach(function (b) {
    b.onclick = async function (e) {
      e.stopPropagation();
      await invoke('kb:remove', b.dataset.del);
      await loadKb();
      if (state.mode === 'kb') renderKbList();
      toast('已移除挂载目录', 'ok');
    };
  });
}

async function buildKbIndex() {
  if (!(state.kb.roots || []).length) { toast('先挂载一个目录', 'err'); return; }
  const off = keyFakeProgress('正在扫描知识库…');
  try {
    const res = await invoke('kb:scan');
    off();
    await loadKb();
    toast('索引完成：' + res.files + ' 个文件 · ' + Math.round(res.chars / 10000) + ' 万字 · ' + (res.ms / 1000).toFixed(1) + 's', 'ok');
    if (state.mode === 'kb') renderKbList();
  } catch (e) { off(); toast('建索引失败：' + e.message, 'err'); }
}

async function renderKbList() {
  const list = $('#docList');
  const q = ($('#searchInput').value || '').trim();
  $('#listTitle').textContent = q ? '知识库检索' : '知识库文件';
  try {
    if (q) {
      state.kb.hits = await invoke('kb:search', { query: q, k: 60 });
    } else {
      state.kb.files = await invoke('kb:list', { limit: 400 });
      state.kb.hits = [];
    }
  } catch (e) { state.kb.hits = []; state.kb.files = []; }
  const items = q ? state.kb.hits : state.kb.files.map(function (f) { return Object.assign({ score: null }, f); });
  $('#listMeta').textContent = items.length + (q ? ' 条命中' : ' 个文件');
  if (!items.length) {
    list.innerHTML = '<div class="muted" style="padding:16px">' + ((state.kb.roots || []).length ? '没有匹配的文件' : '还没有挂载知识库目录') + '</div>';
    return;
  }
  list.innerHTML = items.map(function (f) {
    return '<div class="doc-row kb-file" data-kb="' + esc(f.id) + '">' +
      '<div><div class="kb-name">' + esc(f.name) + '</div><div class="kb-rel">' + esc(f.rel || '') + '</div></div>' +
      '<div class="dr-stat"><span class="chip-status">' + esc(f.category || '') + '</span></div>' +
      '<div class="dr-stat">' + (f.chars || 0).toLocaleString() + ' 字</div>' +
      '</div>';
  }).join('');
  $$('#docList .doc-row').forEach(function (el) { el.onclick = function () { openKbFile(el.dataset.kb, q); }; });
}

async function openKbFile(id, query) {
  const all = (state.kb.hits || []).concat(state.kb.files || []);
  const f = all.find(function (x) { return x.id === id; });
  if (!f) return;
  let snippet = '';
  try { snippet = await invoke('kb:snippets', { id: id, query: query || '', maxChars: 900 }); } catch (e) { snippet = ''; }
  $('#detailEmpty').hidden = true;
  const body = $('#detailBody');
  body.hidden = false;
  body.innerHTML = [
    '<h2>' + esc(f.name) + '</h2>',
    '<div class="sub">' + esc(f.rel || '') + ' · ' + (f.chars || 0).toLocaleString() + ' 字' + (f.score ? ' · score ' + f.score : '') + '</div>',
    '<div class="kv"><span>分类</span><span>' + esc(f.category || '—') + '</span></div>',
    '<div class="kv"><span>类型</span><span>' + esc(f.ext || '') + '</span></div>',
    '<div class="detail-actions"><button class="btn ghost small" id="btnKbOpen">打开所在文件夹</button></div>',
    '<div class="tree-head">相关段落</div>',
    '<div class="chunk">' + esc(snippet || '（无匹配段落）') + '</div>',
  ].join('');
  const openBtn = $('#btnKbOpen');
  if (openBtn) openBtn.onclick = function () { invoke('kb:open', { abs: f.abs }); };
}

function renderTree() {
  const cats = {};
  (state.docs || []).forEach(d => { cats[d.category || '未分类'] = (cats[d.category || '未分类'] || 0) + 1; });
  const total = state.docs.length;
  let html = '<div class="tree-item' + (state.filter.category === '' ? ' active' : '') + '" data-cat=""><span>全部素材</span><span class="n">' + total + '</span></div>';
  Object.keys(cats).sort((a, b) => cats[b] - cats[a]).forEach(c => {
    html += '<div class="tree-item' + (state.filter.category === c ? ' active' : '') + '" data-cat="' + esc(c) + '"><span>' + esc(c) + '</span><span class="n">' + cats[c] + '</span></div>';
  });
  $('#treeList').innerHTML = html;
  $$('#treeList .tree-item').forEach(el => el.onclick = () => { state.filter.category = el.dataset.cat; renderTree(); renderList(); });

  const tags = {};
  (state.docs || []).forEach(d => (d.tags || []).forEach(t => { tags[t] = (tags[t] || 0) + 1; }));
  $('#tagCloud').innerHTML = Object.keys(tags).sort((a, b) => tags[b] - tags[a]).slice(0, 22).map(t =>
    '<span class="tag-pill' + (state.filter.tag === t ? ' active' : '') + '" data-tag="' + esc(t) + '">' + esc(t) + '</span>'
  ).join('') || '<span class="muted">暂无标签</span>';
  $$('#tagCloud .tag-pill').forEach(el => el.onclick = () => {
    state.filter.tag = state.filter.tag === el.dataset.tag ? '' : el.dataset.tag;
    renderTree(); renderList();
  });
}

function visibleDocs() {
  return (state.docs || []).filter(d => {
    if (state.filter.category && d.category !== state.filter.category) return false;
    if (state.filter.tag && (d.tags || []).indexOf(state.filter.tag) < 0) return false;
    return true;
  });
}

function renderList() {
  const docs = visibleDocs();
  $('#listTitle').textContent = state.filter.category || (state.filter.tag ? '标签：' + state.filter.tag : '全部素材');
  $('#listMeta').textContent = docs.length + ' 篇 · ' + docs.reduce((s, d) => s + (d.chars || 0), 0).toLocaleString() + ' 字';
  $('#docList').innerHTML = docs.map(d =>
    '<div class="doc-row' + (state.active === d.id ? ' active' : '') + '" data-id="' + d.id + '">' +
    '<div><div class="dr-name">' + esc(d.name) + '</div><div class="dr-sub"><span class="dr-meta">' + (new Date(d.importedAt).toLocaleString('zh-CN')) + ' · ' + d.chunks + ' 段</span>' +
      (encLabel(d) ? '<span class="enc-chip" title="源文件编码">' + esc(encLabel(d)) + '</span>' : '') +
      (state.dupIds.indexOf(d.id) >= 0 ? '<span class="dup-chip" title="本次导入与已有素材内容一致，已跳过">重复跳过</span>' : '') +
    '</div></div>' +
    '<div class="dr-stat"><span class="chip-status' + (d.engine === 'api' ? ' ok' : '') + '">' + esc(d.category) + '</span></div>' +
    '<div class="dr-stat">' + (d.chars || 0).toLocaleString() + ' 字</div>' +
    '<div class="dr-stat">' + (d.engine === 'api' ? 'AI 分析' : '启发式') + '</div>' +
    '</div>'
  ).join('') || '<div class="muted" style="padding:16px">还没有素材，点击右上角「导入素材」或直接拖拽文件。</div>';
  $$('#docList .doc-row').forEach(el => el.onclick = () => openDoc(el.dataset.id));
}

async function openDoc(id) {
  state.active = id;
  renderList();
  const d = state.docs.find(x => x.id === id);
  if (!d) return;
  const chunks = await invoke('db:chunks', id);
  $('#detailEmpty').hidden = true;
  const body = $('#detailBody');
  body.hidden = false;
  const st = d.stats || {};
  body.innerHTML = [
    '<h2>' + esc(d.name) + '</h2>',
    '<div class="sub">' + esc(d.category) + ' · 置信度 ' + Math.round((d.confidence || 0) * 100) + '% · ' + (d.chars || 0).toLocaleString() + ' 字 · ' + d.chunks + ' 段</div>',
    '<div class="summary">' + esc(d.summary || '—') + '</div>',
    '<div class="kv"><span>标签</span><span>' + ((d.tags || []).join(' / ') || '—') + '</span></div>',
    '<div class="kv"><span>编码</span><span>' + esc(encLabel(d) || '未知') + '</span></div>',
    '<div class="kv"><span>分析引擎</span><span>' + (d.engine === 'api' ? '大模型' : '启发式规则') + '</span></div>',
    (state.dupIds.indexOf(d.id) >= 0 ? '<div class="kv dup-kv"><span>最近导入</span><span>与已有素材重复，已跳过</span></div>' : ''),
    '<div class="kv"><span>句均长度</span><span>' + (st.avgSentence || 0) + ' 字</span></div>',
    '<div class="kv"><span>段均长度</span><span>' + (st.avgParagraph || 0) + ' 字</span></div>',
    '<div class="bar-row"><div class="bl"><span>对话占比</span><span>' + Math.round((st.dialogueRatio || 0) * 100) + '%</span></div><div class="bar"><i style="width:' + Math.round((st.dialogueRatio || 0) * 100) + '%"></i></div></div>',
    '<div class="bar-row"><div class="bl"><span>词面丰富度</span><span>' + Math.round((st.uniqueCharRatio || 0) * 100) + '%</span></div><div class="bar"><i style="width:' + Math.round((st.uniqueCharRatio || 0) * 100) + '%"></i></div></div>',
    '<div class="detail-actions">',
    '  <button class="btn ghost small" id="btnAnalyzeOne"><svg viewBox="0 0 24 24"><use href="#i-sparkles"/></svg>AI 重新分析</button>',
    '  <button class="btn ghost small" id="btnRemoveOne"><svg viewBox="0 0 24 24"><use href="#i-x"/></svg>移出素材库</button>',
    '</div>',
    '<div class="tree-head">索引片段预览</div>',
    (chunks || []).slice(0, 6).map((c, i) => '<div class="chunk"><b style="color:#9d8cff">#' + (i + 1) + '</b> ' + esc(c.slice(0, 260)) + '</div>').join(''),
  ].join('');
  $('#btnAnalyzeOne').onclick = async () => {
    $('#dbStatus').textContent = 'AI 正在分析：' + d.name;
    try {
      await invoke('db:analyze', id);
      await reload();
      toast('分析完成', 'ok');
    } catch (e) { toast('分析失败：' + e.message, 'err'); }
    $('#dbStatus').textContent = '就绪';
  };
  $('#btnRemoveOne').onclick = async () => {
    await invoke('db:remove', id);
    state.active = null;
    $('#detailBody').hidden = true; $('#detailEmpty').hidden = false;
    await reload();
    toast('已移除', 'ok');
  };
}

function renderHits() {
  const box = $('#docList');
  if (!state.hits.length) { renderList(); return; }
  $('#listTitle').textContent = '检索结果';
  $('#listMeta').textContent = state.hits.length + ' 条命中';
  box.innerHTML = state.hits.map((h, i) =>
    '<div class="hit" data-doc="' + h.docId + '"><div class="h-top"><span>' + esc(h.name) + ' · ' + esc(h.category) + '</span><span>score ' + h.score + '</span></div>' +
    '<div class="h-text">' + esc(h.text.slice(0, 220)) + '</div></div>'
  ).join('');
  $$('#docList .hit').forEach(el => el.onclick = () => openDoc(el.dataset.doc));
}

async function importSamples() {
  const off = keyFakeProgress('载入示例素材…');
  try {
    const docs = await invoke('db:importSamples');
    off();
    reportImport(docs, '载入');
    await reload();
  } catch (e) { off(); toast(e.message, 'err'); }
}

async function reload() {
  state.docs = await invoke('db:list');
  state.stats = await invoke('db:stats');
  renderTree();
  renderList();
  const cta = $('#emptyCta');
  if (cta) cta.hidden = state.docs.length > 0;
  if (!state.hits.length) $('#dbStatus').textContent = '已加载 ' + state.docs.length + ' 篇素材';
}

async function doSearch(q) {
  if (!q.trim()) { state.hits = []; renderList(); return; }
  $('#dbStatus').textContent = '检索中…';
  try {
    state.hits = await invoke('db:search', { query: q, k: 12, category: state.filter.category || undefined });
    renderHits();
    $('#dbStatus').textContent = '命中 ' + state.hits.length + ' 条';
  } catch (e) { toast(e.message, 'err'); }
}

function keyFakeProgress(label) {
  $('#dbStatus').textContent = label;
  let p = 8;
  const bar = $('#dbBar');
  const t = setInterval(() => { p = Math.min(92, p + Math.random() * 12); bar.style.width = p + '%'; }, 220);
  return () => { clearInterval(t); bar.style.width = '100%'; setTimeout(() => { bar.style.width = '0%'; }, 700); };
}

function bind() {
  $('#btnImport').onclick = async () => {
    const off = keyFakeProgress('导入并分析中…');
    try {
      const docs = await invoke('db:import');
      off();
      const r = reportImport(docs, '导入');
      await reload();
      $('#dbStatus').textContent = importStatusText(r);
    } catch (e) { off(); toast(e.message, 'err'); }
  };
  $('#btnImport2').onclick = () => $('#btnImport').click();
  $('#btnSamples').onclick = importSamples;
  $('#btnAnalyzeAll').onclick = async () => {
    const off = keyFakeProgress('AI 正在分析全部素材…');
    try {
      const done = await invoke('db:analyzeAll');
      off();
      await reload();
      toast('已完成 ' + done.length + ' 篇分析', 'ok');
    } catch (e) { off(); toast(e.message, 'err'); }
  };
  $('#btnReindex').onclick = async () => {
    const off = keyFakeProgress('重建索引…');
    try { await invoke('db:reindex'); off(); await reload(); toast('索引已重建', 'ok'); }
    catch (e) { off(); toast(e.message, 'err'); }
  };
  let searchTimer = 0;
  $('#searchInput').oninput = (e) => {
    clearTimeout(searchTimer);
    const v = e.target.value;
    searchTimer = setTimeout(function () {
      if (state.mode === 'kb') renderKbList();
      else doSearch(v);
    }, 320);
  };

  // 知识库
  $$('.mode-tab').forEach(function (t) {
    t.onclick = function () {
      state.mode = t.dataset.mode;
      $$('.mode-tab').forEach(function (x) { x.classList.toggle('active', x === t); });
      $('#searchInput').value = '';
      if (state.mode === 'kb') renderKbList();
      else renderList();
    };
  });
  $('#btnKbAdd').onclick = async function () {
    try {
      const root = await invoke('kb:add');
      if (!root) return;
      await loadKb();
      toast('已挂载：' + root.name + '，点「构建索引」开始扫描', 'ok');
    } catch (e) { toast('挂载失败：' + e.message, 'err'); }
  };
  $('#btnKbScan').onclick = buildKbIndex;

  const list = document.querySelector('.db-list');
  ['dragenter', 'dragover'].forEach(ev => list.addEventListener(ev, (e) => {
    e.preventDefault(); list.classList.add('dragging');
  }));
  ['dragleave', 'drop'].forEach(ev => list.addEventListener(ev, (e) => {
    e.preventDefault(); list.classList.remove('dragging');
  }));
  list.addEventListener('drop', async (e) => {
    const files = Array.from(e.dataTransfer.files || []);
    const paths = files.map(f => (window.api.getPath ? window.api.getPath(f) : f.path)).filter(Boolean);
    if (!paths.length) return toast('无法读取文件路径', 'err');
    const off = keyFakeProgress('导入 ' + paths.length + ' 个文件…');
    try {
      const docs = await invoke('db:importPaths', paths);
      off();
      reportImport(docs, '导入');
      await reload();
    } catch (err) { off(); toast(err.message, 'err'); }
  });

  window.api.on('db:changed', () => reload());
  window.api.on('db:progress', (p) => {
    const bar = document.getElementById('dbBar');
    const txt = $('#dbStatus');
    if (!p) return;
    if (p.done) {
      if (bar) bar.style.width = '100%';
      if (txt) txt.textContent = '索引已更新';
      setTimeout(function () { if (bar) bar.style.width = '0%'; }, 900);
      return;
    }
    const pct = p.total ? Math.round((p.done / p.total) * 100) : 0;
    if (bar) bar.style.width = pct + '%';
    if (txt) txt.textContent = '重建索引 ' + p.done + '/' + p.total + ' 篇 · ' + pct + '%';
  });

  window.api.on('kb:changed', () => loadKb());
  window.api.on('kb:progress', (p) => {
    if (!p) return;
    if (p.done) $('#dbStatus').textContent = '索引完成：' + p.files + ' 个文件';
    else $('#dbStatus').textContent = '扫描中… 已处理 ' + (p.scanned || 0) + ' 个文件';
  });
}

(async function boot() {
  bind();
  await reload();
  await loadKb();
  $('#dbStatus').textContent = '已加载 ' + state.docs.length + ' 篇素材';
})();
