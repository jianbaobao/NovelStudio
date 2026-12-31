'use strict';

const $ = (sel, root) => (root || document).querySelector(sel);
const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const state = {
  settings: null,
  projects: [],
  project: null,
  chapterIndex: null,
  job: null,
  jobId: null,
  browser: { tabs: [], activeId: null, visible: false },
  init: null,
  sites: {},
  siteKey: 'fanqie',
  dirty: false,
  providers: [],
  presets: null,
  providerId: 'deepseek',
  fetched: null,
  update: null,
  sessionUsage: { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 },
};

function toast(text, kind) {
  const wrap = $('#toastWrap');
  const el = document.createElement('div');
  el.className = 'toast ' + (kind || '');
  el.textContent = text;
  wrap.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; el.style.transform = 'translateY(8px)'; }, 2600);
  setTimeout(() => el.remove(), 3050);
}

async function invoke(channel, payload) {
  const res = await window.api.invoke(channel, payload);
  if (!res || res.ok === false) throw new Error((res && res.error) || '调用失败');
  return res.data;
}

/* ---------------- 布局自适应 ---------------- */
let boundsRaf = 0;
let lastBoundsKey = '';
let lastVisible = null;
const BP_MIN_W = 560;      // 面板自身最小宽度，太窄了页面按钮会挤成一条
const BP_MIN_MAIN = 380;   // 左侧正文至少留这么宽，别让面板把内容挤没
const BP_STACK_W = 900;    // 窗口窄于此值：面板改成「叠在上面」全屏覆盖（规则在 styles.css）
let bpWidth = 0;           // 用户拖出来的宽度（px），0 = 还没定，用默认比例

/** 窗口太窄时改用浮层，宽度交给 CSS */
function bpStacked() { return window.innerWidth < BP_STACK_W; }

/** 把面板宽度夹在「够宽」和「左边留得住」之间 */
function bpClamp(w) {
  const ws = $('#workspace');
  const total = (ws && ws.clientWidth) || window.innerWidth || 0;
  const max = Math.max(280, total - BP_MIN_MAIN);
  const min = Math.min(BP_MIN_W, max);
  return Math.round(Math.min(max, Math.max(min, Number(w) || 0)));
}

/**
 * 默认宽度：工作区的 55%，且不小于 560px。
 * 如果 55% 已经接近 1000，就顺势撑到 1024 —— 页面视口（innerWidth）能过 1000，
 * driver.useDesktopViewport 里的 1280 模拟就不会再触发，页面按真实尺寸清晰显示。
 */
function bpDefault() {
  const ws = $('#workspace');
  const total = (ws && ws.clientWidth) || window.innerWidth || 0;
  const pct = Math.round(total * 0.55);
  const max = Math.max(280, total - BP_MIN_MAIN);
  const want = (pct >= 960 && max >= 1024) ? Math.max(pct, 1024) : pct;
  return bpClamp(want);
}

/** 写进 CSS 变量 --bpw：分栏列宽、分隔条位置都用它 */
function setPaneWidth(px) {
  const ws = $('#workspace');
  if (!ws) return 0;
  const w = bpClamp(px || bpDefault());
  ws.style.setProperty('--bpw', w + 'px');
  return w;
}

/** 窗口 / 侧栏尺寸变了就重新夹一次；记住的值只有用户拖动才改 */
function syncPaneWidth() {
  if (bpStacked()) return;
  setPaneWidth(bpWidth || bpDefault());
}

/** 记住面板宽度，重启后恢复 */
function rememberPaneWidth() {
  const pane = $('#browserPane');
  const w = bpWidth || bpClamp(pane ? pane.getBoundingClientRect().width : 0);
  if (!state.settings) return;
  state.settings.ui = state.settings.ui || {};
  state.settings.ui.browserPaneWidth = w;
  invoke('settings:set', { ui: { browserPaneWidth: w } }).catch(function () {});
}

function pushBrowserVisible(v) {
  if (lastVisible === v) return;
  lastVisible = v;
  window.api.invoke('browser:visible', v);
}

function syncBrowserBounds() {
  const pane = $('#browserPane');
  const host = $('#browserHost');
  const open = !!pane && pane.offsetParent !== null;
  if (!open) {
    // 先隐藏再清零：反过来的话主进程会把这一下 0×0 当成一次有效布局
    pushBrowserVisible(false);
    lastBoundsKey = '';
    window.api.invoke('browser:bounds', { x: 0, y: 0, width: 0, height: 0 });
    return null;
  }
  // 量的是「真正给 WebContentsView 用的那块」：宿主区域，取整并夹进可视区
  // —— 亚像素和越界都会在窗口边上留黑边，点击坐标也会跟着偏。
  const r = host.getBoundingClientRect();
  const x = Math.max(0, Math.round(r.left));
  const y = Math.max(0, Math.round(r.top));
  const width = Math.max(0, Math.min(Math.round(r.width), window.innerWidth - x));
  const height = Math.max(0, Math.min(Math.round(r.height), window.innerHeight - y));
  // 布局还没算完时会量到 0×0：这一帧不推，留给下一帧 / 补量，
  // 免得把一个「塌陷」的尺寸当成有效值发下去（主进程另有兜底）。
  if (width < 80 || height < 80) return null;
  const key = x + ',' + y + ',' + width + ',' + height;
  if (key !== lastBoundsKey) {
    lastBoundsKey = key;
    window.api.invoke('browser:bounds', { x: x, y: y, width: width, height: height });
  }
  pushBrowserVisible(true);
  return { x: x, y: y, width: width, height: height };
}
function scheduleBounds() {
  if (boundsRaf) return;
  boundsRaf = requestAnimationFrame(() => { boundsRaf = 0; syncBrowserBounds(); });
}

/** 窗口尺寸 / 侧栏折叠 / 拖动分栏：重算面板宽度并重推 bounds */
function onLayoutChange() {
  syncPaneWidth();
  scheduleBounds();
}

/** 拖动分隔条改面板宽度：左右都留够，松手记住宽度 */
function bindBrowserSplitter() {
  const sp = $('#bpSplitter');
  const pane = $('#browserPane');
  if (!sp || !pane) return;
  let drag = null;
  function onMove(e) {
    if (!drag) return;
    bpWidth = bpClamp(drag.w - (e.clientX - drag.x)); // 往左拖 = 面板变宽
    setPaneWidth(bpWidth);
    scheduleBounds();
  }
  function onUp(e) {
    if (!drag) return;
    drag = null;
    document.body.classList.remove('bp-dragging');
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    try { sp.releasePointerCapture(e.pointerId); } catch (err) {}
    rememberPaneWidth();
  }
  sp.addEventListener('pointerdown', function (e) {
    if (!document.body.classList.contains('browser-open') || bpStacked()) return;
    drag = { x: e.clientX, w: pane.getBoundingClientRect().width };
    document.body.classList.add('bp-dragging');
    // 指针捕获：拖到内嵌视图上方时事件也不会断
    try { sp.setPointerCapture(e.pointerId); } catch (err) {}
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    e.preventDefault();
  });
  // 双击分隔条 = 恢复默认比例（记住的是 0，窗口再变大时继续按比例走）
  sp.addEventListener('dblclick', function () {
    if (bpStacked()) return;
    bpWidth = 0;
    setPaneWidth(bpDefault());
    scheduleBounds();
    if (state.settings) {
      state.settings.ui = state.settings.ui || {};
      state.settings.ui.browserPaneWidth = 0;
    }
    invoke('settings:set', { ui: { browserPaneWidth: 0 } }).catch(function () {});
  });
}

function applyLayout() {
  const ws = $('#workspace');
  const open = document.body.classList.contains('browser-open');
  ws.classList.toggle('browser-open', open);
  syncPaneWidth(); // 展开 / 收起面板会改变工作区可用宽度，顺手夹一次
  $('#bpEmpty').style.display = state.browser.tabs.length ? 'none' : 'flex';
  scheduleBounds();
  // 布局动画结束后再量一次：刚打开时量到的高度常常是 0，不补一次视图会保持 0×0
  setTimeout(scheduleBounds, 120);
  setTimeout(scheduleBounds, 420);
  setTimeout(scheduleBounds, 900);
}

function setBrowserOpen(open) {
  document.body.classList.toggle('browser-open', !!open);
  // 强制这次开关都真的推一次 visible：选择器录制等旁路会直接改主进程的可见状态
  lastVisible = null;
  applyLayout();
}

/* ---------------- 视图切换 ---------------- */
function switchView(name) {
  $$('.view').forEach(v => { v.hidden = v.id !== 'view-' + name; });
  $$('.rail-btn').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  state.settings && (state.settings.ui.lastView = name);
  scheduleBounds();
}

/* ---------------- 项目 ---------------- */
function renderProjects() {
  const pop = $('#projectPop');
  pop.innerHTML = '';
  if (!state.projects.length) {
    pop.innerHTML = '<div class="picker-item"><span class="muted">还没有作品，先新建一个</span></div>';
  }
  state.projects.forEach(p => {
    const item = document.createElement('div');
    item.className = 'picker-item' + (state.project && p.id === state.project.id ? ' active' : '');
    item.innerHTML = '<div><div>' + escapeHtml(p.title || p.name) + '</div><div class="pi-meta">' +
      (p.chapters || 0) + ' 章 · ' + (p.words || 0) + ' 字 · ' + formatTime(p.updatedAt) + '</div></div>' +
      (p.published ? '<span class="chip-status ok">' + p.published + ' 已发</span>' : '');
    item.onclick = () => { pop.classList.remove('open'); selectProject(p.id); };
    pop.appendChild(item);
  });
  const sep = document.createElement('div');
  sep.className = 'picker-sep';
  pop.appendChild(sep);
  const add = document.createElement('div');
  add.className = 'picker-item';
  add.innerHTML = '<span>＋ 新建作品</span><span class="pi-meta">Ctrl+N</span>';
  add.onclick = () => { pop.classList.remove('open'); newProjectDialog(); };
  pop.appendChild(add);
  $('#projectName').textContent = state.project ? (state.project.meta.title || state.project.name) : '未选择作品';
}

function formatTime(t) {
  if (!t) return '—';
  const d = new Date(t);
  const diff = Date.now() - t;
  if (diff < 3600e3) return Math.max(1, Math.round(diff / 60000)) + ' 分钟前';
  if (diff < 86400e3) return Math.round(diff / 3600e3) + ' 小时前';
  return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function escapeHtml(s) {
  return String(s === undefined || s === null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

async function selectProject(id) {
  const p = await invoke('project:get', id);
  if (!p) return;
  state.project = p;
  state.chapterIndex = p.chapters.length ? p.chapters[0].index : null;
  renderProjects();
  renderProject();
  await invoke('settings:set', { ui: { lastProjectId: id } });
}

async function newProjectDialog() {
  const name = await promptModal('新建作品', '输入作品名称（可稍后由 AI 生成书名）', '我的新书');
  if (!name) return;
  const p = await invoke('project:create', { name: name });
  state.projects = await invoke('project:list');
  await selectProject(p.id);
  toast('已创建作品：' + name, 'ok');
}

function promptModal(title, hint, def) {
  return new Promise(resolve => {
    const mask = $('#modalMask');
    const modal = $('#modal');
    modal.innerHTML = '<h3>' + escapeHtml(title) + '</h3>' +
      '<div class="field"><label>' + escapeHtml(hint) + '</label><input class="input" id="modalInput" value="' + escapeHtml(def || '') + '"></div>' +
      '<div class="row-actions"><button class="btn ghost" id="modalCancel">取消</button><button class="btn primary" id="modalOk">确定</button></div>';
    mask.hidden = false;
    const input = $('#modalInput');
    input.focus(); input.select();
    const done = (v) => { mask.hidden = true; resolve(v); };
    $('#modalOk').onclick = () => done(input.value.trim());
    $('#modalCancel').onclick = () => done(null);
    input.onkeydown = (e) => { if (e.key === 'Enter') done(input.value.trim()); if (e.key === 'Escape') done(null); };
  });
}

/* ---------------- 渲染项目内容 ---------------- */
/** 粘贴模式下打字速度没意义，直接置灰避免误解 */
function toggleSpeedForMode() {
  const bm = $('#bodyMode');
  const ts = $('#typingSpeed');
  if (!bm || !ts) return;
  const isType = bm.value === 'type';
  ts.disabled = !isType;
  ts.title = isType ? '' : '复制粘贴模式不使用打字速度';
}

(function initBodyMode() {
  const el = document.getElementById('bodyMode');
  if (!el) return;
  el.addEventListener('change', function () {
    toggleSpeedForMode();
    if (state.project) {
      state.project.run = Object.assign({}, state.project.run, { bodyMode: el.value });
      invoke('project:update', { id: state.project.id, patch: { run: state.project.run } }).catch(function () {});
    }
  });
  toggleSpeedForMode();
})();

function renderProject() {
  const p = state.project;
  if (!p) return;
  $('#direction').value = p.direction || '';
  $('#chaptersPerRun').value = p.run.chaptersPerRun || 3;
  $('#targetWords').value = String(p.run.targetWordsPerChapter || 2600);
  const ptEl = $('#platformTitle');
  if (ptEl) ptEl.value = (p.run && p.run.platformTitle) || '';
  const bmEl = $('#bodyMode');
  if (bmEl) {
    bmEl.value = (p.run && p.run.bodyMode) || 'paste';
    toggleSpeedForMode();
  }
  const tsEl = $('#typingSpeed');
  if (tsEl) {
    const raw = (p.run && p.run.typingSpeed) || (state.settings && state.settings.typing && state.settings.typing.speed) || 1.8;
    const n = Number(raw);
    const v = String(Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 1.8);
    if (!Array.prototype.some.call(tsEl.options, (o) => o.value === v)) {
      const o = document.createElement('option');
      o.value = v; o.textContent = v + '×'; tsEl.appendChild(o);
    }
    tsEl.value = v;
  }
  $('#platform').value = p.run.platform || 'fanqie';
  $('#autoPublish').checked = !!p.run.autoPublish;

  $('#metaTitle').value = p.meta.title || '';
  $('#metaGenre').value = p.meta.genre || '';
  $('#metaTags').value = (p.meta.tags || []).join(',');
  $('#metaSynopsis').value = p.meta.synopsis || '';
  $('#pName').value = (p.meta.protagonist && p.meta.protagonist.name) || '';
  $('#pIdentity').value = (p.meta.protagonist && p.meta.protagonist.identity) || '';
  $('#pPersonality').value = (p.meta.protagonist && p.meta.protagonist.personality) || '';
  $('#pGoal').value = (p.meta.protagonist && p.meta.protagonist.goal) || '';
  $('#metaGolden').value = p.meta.goldenFinger || '';
  $('#metaTone').value = p.meta.tone || '';
  $('#metaWorld').value = p.meta.worldview || '';
  renderOutline();
  renderChapters();
  $('#sbProject').textContent = (p.meta.title || p.name) + ' · ' + p.chapters.length + ' 章';
}

function renderOutline() {
  const p = state.project;
  const box = $('#outlineList');
  if (!p || !p.outline.length) { box.innerHTML = '<div class="muted">还没有大纲，点击「生成设定与大纲」。</div>'; $('#outlineCount').textContent = ''; return; }
  $('#outlineCount').textContent = p.outline.length + ' 章已规划';
  box.innerHTML = p.outline.map(o =>
    '<div class="outline-item"><div class="outline-idx">#' + o.index + '</div><div class="outline-body"><b>' + escapeHtml(o.title) + '</b>' +
    '<span>目标：' + escapeHtml(o.goal || '—') + '｜冲突：' + escapeHtml(o.conflict || '—') + '｜钩子：' + escapeHtml(o.hook || '—') + '</span></div></div>'
  ).join('');
}

function renderChapters() {
  const p = state.project;
  const list = $('#chapterList');
  const q = (($('#chapterSearch') || {}).value || '').trim().toLowerCase();
  if (!p || !p.chapters.length) {
    list.innerHTML = '<div class="muted" style="padding:8px">还没有章节</div>';
    $('#chapterTitle').value = ''; $('#chapterBody').value = ''; $('#chapterWords').textContent = '0 字';
    return;
  }
  if (state.chapterIndex == null) state.chapterIndex = p.chapters[0].index;
  const visible = q
    ? p.chapters.filter(c => (c.title || '').toLowerCase().indexOf(q) >= 0 || (c.content || '').toLowerCase().indexOf(q) >= 0)
    : p.chapters;
  if (!visible.length) {
    list.innerHTML = '<div class="muted" style="padding:8px">没有匹配「' + escapeHtml(q) + '」的章节</div>';
    return;
  }
  list.innerHTML = visible.map(c => {
    const statusMap = { draft: ['草稿', ''], written: ['已写', ''], published: ['已发布', 'ok'], failed: ['失败', 'fail'] };
    const s = statusMap[c.status] || ['草稿', ''];
    const errTip = c.status === 'failed' && c.error ? ' title="' + escapeHtml(String(c.error).slice(0, 120)) + '"' : '';
    const retryBtn = c.status === 'failed' ? '<button class="ci-retry" data-retry="' + c.index + '" title="只重传这一章">重传</button>' : '';
    return '<div class="chapter-item' + (c.index === state.chapterIndex ? ' active' : '') + '" data-index="' + c.index + '"' + errTip + '>' +
      '<div class="ci-title">第' + c.index + '章 ' + escapeHtml(String(c.title || '').replace(/^\s*第[0-9一二三四五六七八九十百千]+章[\s　:：、.·-]*/, '') || '未命名') + '</div>' +
      '<div class="ci-meta"><span>' + (c.words || 0) + ' 字</span><span class="chip-status ' + s[1] + '">' + s[0] + '</span>' + retryBtn + '</div></div>';
  }).join('');
  $$('.chapter-item', list).forEach(el => {
    el.onclick = async (ev) => {
      // 点「重传」按钮时不要切章
      if (ev && ev.target && ev.target.dataset && ev.target.dataset.retry) return;
      if (state.dirty) await saveChapter(true);
      state.chapterIndex = Number(el.dataset.index);
      renderChapters();
    };
  });
  $$('.ci-retry', list).forEach(btn => {
    btn.onclick = async (ev) => {
      ev.stopPropagation();
      const idx = Number(btn.dataset.retry);
      if (!state.project) return;
      btn.disabled = true; btn.textContent = '…';
      try {
        await invoke('job:create', {
          type: 'publish', projectId: state.project.id,
          platform: ($('#platform') || {}).value,
          chaptersPerRun: 1, onlyIndex: idx, createBook: false, fillBookMeta: false,
        });
        toast('开始重传第 ' + idx + ' 章', 'ok');
        startJobTicker();
      } catch (e) { toast('重传失败：' + e.message, 'err'); btn.disabled = false; btn.textContent = '重传'; }
    };
  });
  const cur = p.chapters.find(c => c.index === state.chapterIndex);
  if (cur) {
    $('#chapterTitle').value = cur.title || '';
    $('#chapterBody').value = cur.content || '';
    $('#chapterWords').textContent = (cur.content || '').replace(/\s/g, '').length + ' 字';
    const st = $('#chapterStatus');
    st.textContent = cur.status === 'published' ? '已发布' : (cur.status === 'failed' ? '发布失败' : '草稿');
    st.className = 'chip-status ' + (cur.status === 'published' ? 'ok' : (cur.status === 'failed' ? 'fail' : ''));
  }
}

/* ---------------- 任务 ---------------- */
function jobPayload(type, extra) {
  const p = state.project;
  if (!p) { toast('请先选择或新建作品', 'err'); return null; }
  const count = Number($('#chaptersPerRun').value) || 1;
  const targetWords = Number($('#targetWords').value) || 2600;
  const platform = $('#platform').value;
  const autoPublish = $('#autoPublish').checked;
  const autoCreateBook = $('#autoCreateBook') ? $('#autoCreateBook').checked : true;
  const dryRun = $('#dryRunCreate') ? $('#dryRunCreate').checked : false;
  const dryRunPublish = $('#dryRunPublish') ? $('#dryRunPublish').checked : false;
  const batchMode = ($('#batchMode') && $('#batchMode').value) || 'each';
  const bodyMode = ($('#bodyMode') && $('#bodyMode').value) || 'paste';
  const spec = Object.assign({
    type: type,
    projectId: p.id,
    chaptersPerRun: type === 'publish' ? Math.max(1, count) : count,
    batchSize: batchMode === 'batch' ? count : 1,
    targetWords: targetWords,
    platform: platform,
    autoPublish: autoPublish,
    createBook: autoCreateBook,
    dryRun: dryRun,
    dryRunPublish: dryRunPublish,
    bodyMode: bodyMode,
    platformTitle: ($('#platformTitle') ? $('#platformTitle').value.trim() : ''),
    fillBookMeta: true,
    typingSpeed: ($('#typingSpeed') ? Number($('#typingSpeed').value) : 0) || (state.settings ? (state.settings.typing.speed || 1.8) : 1.8),
    direction: $('#direction').value,
  }, extra || {});
  // 创作台参数写回项目：否则任务过程中的 refreshProject() → renderProject()
  // 会把「章节数 / 自动上架」重置成项目里的旧值，用户刚改的参数看起来像没生效
  p.run = Object.assign({}, p.run, {
    chaptersPerRun: spec.chaptersPerRun,
    targetWordsPerChapter: targetWords,
    typingSpeed: Number($('#typingSpeed') ? $('#typingSpeed').value : 0) || 1.8,
    bodyMode: bodyMode,
    platformTitle: ($('#platformTitle') ? $('#platformTitle').value.trim() : ''),
    platform: platform,
    autoPublish: autoPublish,
  });
  invoke('project:update', { id: p.id, patch: { run: p.run } }).catch(() => {});
  return spec;
}

let jobTicker = null;
function startJobTicker() {
  clearInterval(jobTicker);
  const startedAt = Date.now();
  jobTicker = setInterval(function () {
    const st = $('#jobStage');
    const eta = $('#jobEta');
    if (!eta || !st) return;
    const running = state.job && state.job.status === 'running';
    if (!running) { clearInterval(jobTicker); jobTicker = null; return; }
    // 打字阶段由 typing 事件自己写 ETA，这里只补「等待模型」的耗时
    if (String(eta.textContent || '').indexOf('第') === 0) return;
    const secs = Math.round((Date.now() - startedAt) / 1000);
    eta.textContent = '已用时 ' + secs + 's' + (secs > 8 ? ' · 等待模型响应…' : '');
  }, 1000);
}

async function startJob(spec) {
  if (!spec) return;
  startJobTicker();
  $('#btnStop').disabled = false;
  $('#livePreview').textContent = '';
  $('#statusDot').classList.add('busy');
  $('#jobHint').textContent = '任务进行中';
  try {
    const job = await invoke('job:create', spec);
    state.jobId = job.id;
  } catch (e) { toast(e.message, 'err'); }
}

/** 实时日志：一条一行，自动滚到底，最多保留 300 行 */
const JOB_LOG_MAX = 300;
function appendJobLog(text, level) {
  const box = $('#jobLog');
  if (!box || !text) return;
  const empty = box.querySelector('.job-log-empty');
  if (empty) empty.remove();
  const row = document.createElement('div');
  row.className = 'job-log-line ' + (level || 'info');
  const t = new Date();
  const hh = String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0') + ':' + String(t.getSeconds()).padStart(2, '0');
  const time = document.createElement('time');
  time.textContent = hh;
  const span = document.createElement('span');
  span.textContent = String(text);
  row.appendChild(time);
  row.appendChild(span);
  box.appendChild(row);
  while (box.children.length > JOB_LOG_MAX) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

function fmtNum(n) {
  const v = Number(n) || 0;
  if (v >= 1000000) return (v / 1000000).toFixed(2) + 'M';
  if (v >= 10000) return (v / 1000).toFixed(1) + 'k';
  return String(Math.round(v));
}

/** 会话累计（写进 localStorage，重开程序也不清零） */
const USAGE_KEY = 'ns.usage.session';
function loadSessionUsage() {
  try {
    const raw = localStorage.getItem(USAGE_KEY);
    const o = raw ? JSON.parse(raw) : null;
    if (o && typeof o === 'object') return { prompt: o.prompt || 0, completion: o.completion || 0, cacheHit: o.cacheHit || 0, cacheMiss: o.cacheMiss || 0 };
  } catch (e) {}
  return { prompt: 0, completion: 0, cacheHit: 0, cacheMiss: 0 };
}
function saveSessionUsage() {
  try { localStorage.setItem(USAGE_KEY, JSON.stringify(state.sessionUsage)); } catch (e) {}
}
function addSessionUsage(u) {
  if (!u) return;
  state.sessionUsage.prompt += u.promptTokens || 0;
  state.sessionUsage.completion += u.completionTokens || 0;
  state.sessionUsage.cacheHit += u.cacheHit || 0;
  state.sessionUsage.cacheMiss += u.cacheMiss || 0;
  saveSessionUsage();
  renderSessionUsage();
}
function renderSessionUsage() {
  const el = $('#sbUsage');
  if (!el) return;
  const s = state.sessionUsage || { completion: 0 };
  el.innerHTML = '累计 <b>' + fmtNum(s.completion || 0) + '</b> tok';
  const total = (s.cacheHit || 0) + (s.cacheMiss || 0);
  el.title = '本次累计：输出 ' + (s.completion || 0).toLocaleString() + ' tok · 输入 ' + (s.prompt || 0).toLocaleString() + ' tok'
    + (total ? ' · 缓存命中 ' + Math.round((s.cacheHit / total) * 100) + '%' : '');
}

/** 实时 token 面板：输出 / 速度 / 缓存命中 / 输入 */
function renderUsage(job) {
  const strip = $('#usageStrip');
  if (!strip) return;
  const u = job && job.usage;
  const hasData = u && (u.live || u.chapters > 0 || u.liveTokens > 0);
  if (!hasData) { strip.hidden = true; return; }
  strip.hidden = false;
  const out = u.live ? (u.liveTokens || 0) : (u.completionTokens || 0);
  const tps = u.live ? (u.liveTps || 0) : (u.tps || 0);
  const total = (u.cacheHit || 0) + (u.cacheMiss || 0);
  const hitPct = total > 0 ? Math.round((u.cacheHit / total) * 1000) / 10 : null;
  const offline = u.source === 'offline';
  $('#usOut').textContent = fmtNum(out);
  // 离线引擎是本地即时生成，tok/s 没有参考价值，显示「—」
  $('#usTps').textContent = offline ? '—' : (tps ? tps.toFixed(1) : '0');
  $('#usIn').textContent = fmtNum(u.promptTokens || 0);
  const cacheEl = $('#usCache');
  cacheEl.textContent = hitPct === null ? '—' : hitPct.toFixed(1) + '%';
  cacheEl.parentElement.classList.toggle('hit', hitPct !== null && hitPct >= 50);
  $('#usIn').parentElement.title = u.source === 'api' ? '来自服务商返回的 usage' : '按字符估算（该服务商未返回 usage）';
}

function onJobUpdate(job) {
  if (!job) return;
  if (state.jobId && job.id !== state.jobId) return;
  state.job = job;
  renderUsage(job);
  $('#jobBar').style.width = (job.percent || 0) + '%';
  $('#jobStage').textContent = job.stage || '空闲';
  $('#jobHint').textContent = job.status === 'running' ? '进行中' : (job.status === 'done' ? '已完成' : (job.status === 'failed' ? '失败' : '等待'));
  if (job.status !== 'running') {
    if (jobTicker) { clearInterval(jobTicker); jobTicker = null; }
    const stopBtn = $('#btnStop');
    stopBtn.disabled = true;
    stopBtn.dataset.force = '0';
    stopBtn.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-pause"/></svg>停止';
    $('#statusDot').classList.remove('busy');
    $('#jobEta').textContent = '';
  }
  if (job.status === 'done') toast('任务完成', 'ok');
  if (job.status === 'failed') toast('任务失败：' + (job.error || ''), 'err');
  if (job.status === 'running') {
    $('#statusText').textContent = job.stage || '运行中';
    $('#statusDot').classList.add('busy');
  }
}

let previewRaf = 0;
let pendingPreview = null;
function onJobEvent(evt) {
  const e = evt.event;
  if (!e) return;
  if (e.type === 'chapter:delta') {
    // 写作时事件很密（≈15 次/秒）：用 rAF 合并成每帧一次，避免反复强制重排拖慢界面
    pendingPreview = { index: e.index, chars: e.chars, text: e.text };
    if (!previewRaf) {
      previewRaf = requestAnimationFrame(function () {
        previewRaf = 0;
        const d = pendingPreview;
        if (!d) return;
        const box = $('#livePreview');
        if (!box) return;
        box.textContent = '第' + d.index + '章 · ' + d.chars + ' 字\n\n' + d.text;
        box.scrollTop = box.scrollHeight;
      });
    }
  } else if (e.type === 'chapter:done') {
    const u = e.usage;
    toast('第' + e.index + '章生成完成（' + e.words + ' 字' + (u ? ' · ' + fmtNum(u.completionTokens) + ' tok · ' + u.tps + ' tok/s' : '') + '）', 'ok');
    refreshProject();
  } else if (e.type === 'usage:done') {
    addSessionUsage(e.usage);
  } else if (e.type === 'meta' || e.type === 'phase' || e.type === 'warn') {
    // 注意：'error' 不在这里处理，否则下面带截图的那段永远是死代码
    appendJobLog(e.text, e.type === 'warn' ? 'warn' : (e.type === 'meta' ? 'step' : 'info'));
  } else if (e.type === 'typing') {
    $('#jobEta').textContent = '第' + e.index + '章 ' + e.percent.toFixed(0) + '% · 预计剩余 ' + Math.max(1, Math.round(e.etaMs / 1000)) + 's';
  } else if (e.type === 'need-login') {
    toast(e.text, 'err');
    setBrowserOpen(true);
  } else if (e.type === 'error') {
    appendJobLog(e.text + (e.screenshot ? '（截图：' + e.screenshot + '）' : '') + (e.dump ? '（页面快照：' + e.dump + '）' : ''), 'error');
    toast('失败：' + e.text + (e.screenshot ? '（已留存截图）' : ''), 'err');
    if (e.screenshot) appendShotChip(e.screenshot, e.index);
  } else if (e.type === 'chapter:begin') {
    $('#statusText').textContent = '开始发布第 ' + e.index + ' 章';
  }
}

let refreshTimer = 0;
let refreshing = null;
async function refreshProject() {
  if (!state.project) return;
  // 合并抖动：1 秒内多次请求只刷新一次，避免章节完成瞬间连续重绘
  if (refreshing) return refreshing;
  if (refreshTimer) return;
  refreshing = (async function () {
    const p = await invoke('project:get', state.project.id);
    if (p) { state.project = p; renderProject(); }
    state.projects = await invoke('project:list');
    renderProjects();
    if (typeof window.__refreshRetryBadge === 'function') { try { window.__refreshRetryBadge(); } catch (e) {} }
  })().finally(function () {
    refreshing = null;
    clearTimeout(refreshTimer);
    refreshTimer = setTimeout(function () { refreshTimer = 0; }, 900);
  });
  return refreshing;
}

/* ---------------- 设置 ---------------- */
function fillSettings() {
  const s = state.settings;
  if (!s) return;
  state.providers = (s.ai.providers && s.ai.providers.length) ? s.ai.providers.map(function (p) { return Object.assign({}, p); }) : [];
  state.providerId = s.ai.provider || (state.providers[0] || {}).id || 'deepseek';
  renderProviders();
  $('#aiEngine').value = s.engine;
  $('#aiTemp').value = s.ai.temperature;
  $('#aiTokens').value = s.ai.maxTokens;
  $('#tyBase').value = s.typing.baseDelayMs;
  $('#tyJitter').value = s.typing.jitterMs;
  $('#tyPunct').value = s.typing.punctuationPauseMs;
  $('#tyPara').value = s.typing.paragraphPauseMs;
  $('#tyMistake').value = s.typing.mistakeRate;
  $('#tySpeed').value = s.typing.speed || 1;
  $('#pubRetry').value = s.publish.retry;
  $('#pubGap').value = s.publish.chapterGapMs;
  $('#pubStop').value = String(s.publish.stopOnError);
  if ($('#pubAutoRetry')) $('#pubAutoRetry').value = String(s.publish.autoRetryFailed !== false);
  if ($('#pubRetryBudget')) $('#pubRetryBudget').value = Math.round((s.publish.retryBudgetMs || 300000) / 60000);
  if ($('#pubChapterTimeout')) $('#pubChapterTimeout').value = Math.round((s.publish.chapterTimeoutMs || 540000) / 60000);
  if ($('#pubStall')) $('#pubStall').value = Math.round((s.publish.stallTimeoutMs === undefined ? 180000 : s.publish.stallTimeoutMs) / 1000);
  if ($('#pubAutoResume')) $('#pubAutoResume').value = String(s.publish.autoResume !== false);
  if ($('#pubAutoContinue')) $('#pubAutoContinue').value = String(s.publish.autoContinue !== false);
  if ($('#pubAiDeclare')) $('#pubAiDeclare').value = String(s.publish.aiDeclare || 'default');
  $('#dataDir').textContent = state.init ? state.init.dataDir : '—';
  $('#useRefs').checked = s.writing.useTrainingRefs !== false;
  updateEngineBadge();
}

function currentProvider() {
  if (!state.providers || !state.providers.length) return null;
  return state.providers.find(function (p) { return p.id === state.providerId; }) || state.providers[0];
}

function updateEngineBadge() {
  const badge = $('#engineBadge');
  const s = state.settings;
  if (!s) return;
  const cur = currentProvider();
  const key = (cur && cur.apiKey) || s.ai.apiKey || '';
  const isApi = s.engine !== 'offline' && !!String(key).trim();
  badge.classList.toggle('offline', !isApi);
  const label = isApi ? ('API · ' + ((cur && cur.model) || s.ai.model)) : '离线引擎';
  badge.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-cpu"/></svg><span>' + escapeHtml(label) + '</span>';
}

async function saveSettings() {
  const patch = {
    engine: $('#aiEngine').value,
    ai: {
      provider: state.providerId,
      providers: state.providers,
      baseUrl: (currentProvider() || {}).baseUrl || '',
      model: (currentProvider() || {}).model || '',
      apiKey: (currentProvider() || {}).apiKey || '',
      temperature: Number($('#aiTemp').value) || 1.1,
      maxTokens: Number($('#aiTokens').value) || 8000,
    },
    typing: {
      baseDelayMs: Number($('#tyBase').value) || 46,
      jitterMs: Number($('#tyJitter').value) || 34,
      punctuationPauseMs: Number($('#tyPunct').value) || 210,
      paragraphPauseMs: Number($('#tyPara').value) || 620,
      mistakeRate: Number($('#tyMistake').value) || 0,
      speed: Number($('#tySpeed').value) || 1,
    },
    publish: {
      retry: Number($('#pubRetry').value) || 0,
      chapterGapMs: Number($('#pubGap').value) || 2000,
      stopOnError: $('#pubStop').value === 'true',
      autoRetryFailed: !$('#pubAutoRetry') || $('#pubAutoRetry').value === 'true',
      retryBudgetMs: (Number($('#pubRetryBudget') ? $('#pubRetryBudget').value : 0) || 5) * 60000,
      chapterTimeoutMs: (Number($('#pubChapterTimeout') ? $('#pubChapterTimeout').value : 0) || 9) * 60000,
      stallTimeoutMs: (Number($('#pubStall') ? $('#pubStall').value : 180) || 0) * 1000,
      autoResume: !$('#pubAutoResume') || $('#pubAutoResume').value === 'true',
      autoContinue: !$('#pubAutoContinue') || $('#pubAutoContinue').value === 'true',
      aiDeclare: $('#pubAiDeclare') ? $('#pubAiDeclare').value : 'default',
    },
    writing: { useTrainingRefs: $('#useRefs').checked },
  };
  state.settings = await invoke('settings:set', patch);
  updateEngineBadge();
  toast('设置已保存', 'ok');
}

/* ---------------- 浏览器 ---------------- */
function renderTabs() {
  const strip = $('#tabStrip');
  const b = state.browser;
  strip.innerHTML = '';
  (b.tabs || []).forEach(t => {
    const el = document.createElement('div');
    el.className = 'bp-tab' + (t.id === b.activeId ? ' active' : '');
    el.innerHTML = '<span>' + escapeHtml(t.title || '新标签页') + '</span>';
    const x = document.createElement('div');
    x.className = 'x';
    x.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-x"/></svg>';
    x.onclick = (e) => { e.stopPropagation(); invoke('browser:close', t.id); };
    el.appendChild(x);
    el.onclick = () => invoke('browser:activate', t.id);
    strip.appendChild(el);
  });
  if (!b.tabs || !b.tabs.length) {
    strip.innerHTML = '<div class="bp-tab active"><span>空白页</span></div>';
  }
  $('#bpEmpty').style.display = (b.tabs && b.tabs.length) ? 'none' : 'flex';
  const active = (b.tabs || []).find(t => t.id === b.activeId);
  if (active && document.activeElement !== $('#urlInput')) $('#urlInput').value = active.url || '';
}

function onBrowserState(s) {
  state.browser = s;
  renderTabs();
  // 新建 / 切换标签页时主进程会重新套一次 bounds，这里强制下一帧再推一遍，
  // 免得新标签页停在「上次的旧尺寸」甚至 0×0（syncBrowserBounds 有去重）。
  lastBoundsKey = '';
  scheduleBounds();
}

async function openSite(site, path) {
  setBrowserOpen(true);
  await invoke('browser:open', { site: site, path: path || '/' });
  setTimeout(scheduleBounds, 60);
}

/* ---------------- 数据面板 ---------------- */
async function renderDbStats() {
  try {
    const st = await invoke('db:stats');
    const docs = await invoke('db:list');
    const cats = Object.keys(st.categories || {}).length;
    $('#dbStats').innerHTML = [
      ['素材文档', st.docs || 0, '篇'],
      ['素材字数', ((st.chars || 0) / 10000).toFixed(1), '万字'],
      ['归类题材', cats, '类'],
      ['索引片段', 'BM25', ''],
    ].map(x => '<div class="stat"><div class="k">' + x[0] + '</div><div class="v">' + x[1] + '<small>' + x[2] + '</small></div></div>').join('');
    $('#recentDocs').innerHTML = docs.slice(0, 5).map(d =>
      '<div class="dm"><span>' + escapeHtml(d.name) + '</span><span class="muted">' + escapeHtml(d.category) + ' · ' + d.chars + ' 字</span></div>'
    ).join('') || '<div class="muted">还没有导入素材，打开训练数据库导入。</div>';
  } catch (e) { /* ignore */ }
}

/* ---------------- 首次启动引导 ---------------- */
const ob = { step: 1, presetId: null };

function showOnboard() {
  const mask = $('#onboard');
  if (!mask) return;
  mask.hidden = false;
  ob.step = 1;
  renderObStep();
}

function hideOnboard(markDone) {
  const mask = $('#onboard');
  if (mask) mask.hidden = true;
  if (markDone) invoke('settings:set', { ui: { onboarded: true } }).catch(function () {});
}

function renderObStep() {
  $$('.ob-step').forEach(function (s) { s.hidden = Number(s.dataset.step) !== ob.step; });
  $$('.ob-dot').forEach(function (d) { d.classList.toggle('active', Number(d.dataset.dot) <= ob.step); });
  if (ob.step === 1) renderObPresets();
}

function renderObPresets() {
  const box = $('#obPresets');
  if (!box) return;
  const list = (state.presets || []).filter(function (p) { return p.id !== 'custom'; });
  box.innerHTML = list.map(function (p) {
    return '<button class="ob-preset' + (ob.presetId === p.id ? ' active' : '') + '" data-id="' + escapeHtml(p.id) + '">' +
      '<b>' + escapeHtml(p.name) + '</b><span>' + escapeHtml(p.note || '') + '</span></button>';
  }).join('') + '<button class="ob-preset' + (ob.presetId === 'custom' ? ' active' : '') + '" data-id="custom"><b>自定义</b><span>任何 OpenAI 兼容端点</span></button>';
  $$('.ob-preset', box).forEach(function (b) {
    b.onclick = function () {
      ob.presetId = b.dataset.id;
      const preset = (state.presets || []).find(function (p) { return p.id === ob.presetId; });
      $('#obFields').hidden = false;
      $('#obBase').value = (preset && preset.baseUrl) || '';
      $('#obModel').value = (preset && preset.models && preset.models[0]) || '';
      $('#obKey').value = '';
      $('#obTestResult').textContent = '';
      $('#obTestResult').className = 'hint';
      renderObPresets();
    };
  });
}

async function obTestConnection() {
  const out = $('#obTestResult');
  out.className = 'hint';
  out.textContent = '测试中…';
  try {
    const r = await invoke('ai:test', {
      provider: {
        id: 'ob', name: '引导测试', protocol: ((state.presets || []).find(function (p) { return p.id === ob.presetId; }) || {}).protocol || 'openai',
        baseUrl: $('#obBase').value.trim(), model: $('#obModel').value.trim(), apiKey: $('#obKey').value.trim(),
      },
    });
    out.className = 'hint ok';
    out.textContent = '✓ ' + r.model + ' · ' + r.ms + 'ms · 回复「' + r.reply + '」';
  } catch (e) {
    out.className = 'hint err';
    out.textContent = '✗ ' + e.message;
  }
}

async function obPullModels() {
  const preset = (state.presets || []).find(function (p) { return p.id === ob.presetId; }) || {};
  const btn = $('#obPull');
  const old = btn.textContent;
  btn.disabled = true;
  btn.textContent = '拉取中…';
  try {
    const r = await invoke('ai:models', {
      provider: {
        id: 'ob', name: '引导', protocol: preset.protocol || 'openai',
        baseUrl: $('#obBase').value.trim(), model: '', apiKey: $('#obKey').value.trim(),
      },
    });
    let dl = document.getElementById('obModelList');
    if (!dl) {
      dl = document.createElement('datalist');
      dl.id = 'obModelList';
      document.body.appendChild(dl);
    }
    dl.innerHTML = r.models.map(function (m) { return '<option value="' + escapeHtml(m) + '">'; }).join('');
    $('#obModel').setAttribute('list', 'obModelList');
    if (!$('#obModel').value) $('#obModel').value = r.models[0];
    toast('拉取到 ' + r.count + ' 个模型，可下拉选择', 'ok');
  } catch (e) {
    toast('拉取失败：' + e.message, 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = old;
  }
}

async function obStep1Next(useOffline) {
  if (!useOffline && ob.presetId) {
    const preset = (state.presets || []).find(function (p) { return p.id === ob.presetId; });
    let id = ob.presetId;
    if (state.providers.some(function (p) { return p.id === id; })) id = id + '_' + Date.now().toString(36);
    const p = {
      id: id, preset: ob.presetId, name: (preset && preset.name) || '自定义',
      protocol: (preset && preset.protocol) || 'openai',
      baseUrl: $('#obBase').value.trim(), model: $('#obModel').value.trim(), apiKey: $('#obKey').value.trim(),
    };
    state.providers.push(p);
    state.providerId = p.id;
    await invoke('settings:set', { engine: 'auto', ai: { provider: p.id, providers: state.providers, baseUrl: p.baseUrl, model: p.model, apiKey: p.apiKey } });
  } else if (useOffline) {
    await invoke('settings:set', { engine: 'offline' });
  }
  state.settings = await invoke('settings:get');
  updateEngineBadge();
  ob.step = 2;
  renderObStep();
}

async function obStep2Next() {
  const name = $('#obTitle').value.trim() || '我的第一本书';
  const dir = $('#obDirection').value.trim();
  let project = state.project;
  if (!project) {
    project = await invoke('project:create', { name: name });
    state.projects = await invoke('project:list');
    await selectProject(project.id);
  }
  $('#direction').value = dir;
  await invoke('project:update', { id: project.id, patch: { direction: dir } });
  ob.step = 3;
  renderObStep();
  $('#obSummary').textContent = '作品《' + name + '》已创建，正在用 AI 生成设定与大纲…';
  try {
    await invoke('job:create', {
      type: 'plan', projectId: project.id, chaptersPerRun: 3,
      targetWords: 2600, platform: ($('#platform') || {}).value || 'fanqie',
      autoPublish: false, direction: dir, outlineCount: 12,
    });
    $('#obSummary').textContent = '作品《' + name + '》已创建，设定与大纲正在生成，稍等几秒就能在「设定」页看到。';
  } catch (e) {
    $('#obSummary').textContent = '作品已创建，但生成设定失败：' + e.message;
  }
}

/** 新手引导：先写一章看效果（只写不发，绝不会碰平台） */
async function obWriteFirstChapter() {
  hideOnboard(true);
  if (!state.project) { toast('请先创建作品', 'err'); return; }
  await startJob({
    type: 'write', projectId: state.project.id, chaptersPerRun: 1, batchSize: 1,
    targetWords: 2200, autoPublish: false, fillBookMeta: false,
    direction: $('#direction').value || state.project.direction,
  });
}

/* ---------------- 发布前体检 ---------------- */
async function runQualityCheck() {
  const content = $('#chapterBody') ? $('#chapterBody').value : '';
  const title = $('#chapterTitle') ? $('#chapterTitle').value : '';
  if (!content.trim()) { toast('这一章还没有正文', 'err'); return; }
  let res = null;
  try {
    res = await invoke('quality:check', { content: content, title: title });
  } catch (e) { toast('体检失败：' + e.message, 'err'); return; }
  showQualityModal(res, content);
}

function showQualityModal(res, content) {
  const mask = $('#modalMask');
  const modal = $('#modal');
  const color = res.level === 'high' ? '#f47174' : res.level === 'mid' ? '#f7b955' : res.level === 'low' ? '#7c8cff' : '#34d399';
  const rows = res.issues.length
    ? res.issues.map(function (it, i) {
        const c = it.level === 'high' ? '#f47174' : it.level === 'mid' ? '#f7b955' : '#9aa3bd';
        return '<button class="qi" data-i="' + i + '"><b style="color:' + c + '">' + escapeHtml(it.title) + '</b>' +
          '<span>' + escapeHtml(it.message) + '</span>' +
          (it.snippet ? '<i>' + escapeHtml(it.snippet) + '</i>' : '') + '</button>';
      }).join('')
    : '<div class="qi-empty">没发现明显问题，可以发布。</div>';
  modal.innerHTML = '<h3>发布前体检 <span style="color:' + color + ';font-size:13px">' + res.score + ' 分</span></h3>' +
    '<p class="qi-sum">' + escapeHtml(res.summary) + ' · 正文 ' + res.words + ' 字 · 红线 ' + (res.counts.high || 0) + ' / 风险 ' + (res.counts.mid || 0) + ' / 提示 ' + (res.counts.low || 0) + '</p>' +
    '<div class="qi-list">' + rows + '</div>' +
    '<div class="row-actions"><button class="btn ghost" id="qmClose">关闭</button></div>';
  mask.hidden = false;
  $('#qmClose').onclick = function () { mask.hidden = true; };
  $$('#modal .qi').forEach(function (el) {
    el.onclick = function () {
      const it = res.issues[Number(el.dataset.i)];
      const body = $('#chapterBody');
      if (!body || !it) return;
      body.focus();
      const pos = Math.max(0, Math.min(content.length, it.index || 0));
      body.setSelectionRange(pos, Math.min(content.length, pos + 20));
      const ratio = content.length ? pos / content.length : 0;
      body.scrollTop = Math.max(0, body.scrollHeight * ratio - body.clientHeight / 2);
      mask.hidden = true;
    };
  });
}

/* ---------------- 内置 OTA 升级 ---------------- */
const UPDATE_SEEN_KEY = 'ns.update.seen';

function compareVer(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
  const pb = String(b).replace(/^v/i, '').split('.').map(function (x) { return parseInt(x, 10) || 0; });
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

/** 把 markdown 更新说明拍平成纯文本，避免弹窗里出现一堆 ## */
function formatNotes(md) {
  if (!md) return '（这个版本没有写更新说明）';
  const BT = String.fromCharCode(96);
  const codeRe = new RegExp(BT + '([^' + BT + ']+)' + BT, 'g');
  return String(md)
    .split('\n')
    .map(function (line) {
      return line
        .replace(/^#{1,6}\s*/, '')
        .replace(/^\s*[-*]\s+/, '· ')
        .replace(/\*\*(.+?)\*\*/g, '$1')
        .replace(codeRe, '$1')
        .replace(/\[(.+?)\]\((.+?)\)/g, '$1（$2）');
    })
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function openUpdateModal() {
  const mask = $('#updateMask');
  if (!mask) return;
  mask.hidden = false;
  $('#ubNotes').textContent = '';
  $('#ubProgress').hidden = true;
  $('#ubInstall').disabled = true;
  $('#ubInstall').textContent = '下载并安装';
  runUpdateCheck(true);
}

function closeUpdateModal() {
  const mask = $('#updateMask');
  if (mask) mask.hidden = true;
}

async function runUpdateCheck(force) {
  const sub = $('#ubSub');
  if (sub) sub.textContent = '正在检查最新版本…';
  try {
    const info = await invoke('update:check', { force: !!force });
    state.update = info;
    const ahead = !info.hasUpdate && info.latest && compareVer(info.current, info.latest) > 0;
    if (sub) {
      sub.textContent = info.hasUpdate
        ? ('发现新版本 ' + info.latest + '，可直接下载安装')
        : ahead
          ? ('本地版本比发布页更新（发布页 v' + info.latest + '）')
          : ('已是最新版本（' + info.current + '）');
    }
    if ($('#ubCurrent')) $('#ubCurrent').textContent = 'v' + info.current;
    if ($('#ubLatest')) $('#ubLatest').textContent = 'v' + info.latest;
    if ($('#ubNotes')) $('#ubNotes').textContent = formatNotes(info.notes);
    const btn = $('#ubInstall');
    if (btn) {
      btn.disabled = !info.hasUpdate || !info.setup;
      btn.textContent = info.hasUpdate ? '下载并安装' : '已是最新';
    }
    const ver = $('#sbVersion');
    if (ver) {
      ver.classList.toggle('has-update', !!info.hasUpdate);
      ver.title = info.hasUpdate ? ('发现新版本 v' + info.latest + '，点击升级') : '检查更新';
      if (info.hasUpdate && force !== 'silent') { /* 弹窗里已提示 */ }
    }
    // 静默检查：只在有新版本时提醒一次
    if (force === 'silent' && info.hasUpdate) {
      let seen = '';
      try { seen = localStorage.getItem(UPDATE_SEEN_KEY) || ''; } catch (e) {}
      if (seen !== info.latest) {
        try { localStorage.setItem(UPDATE_SEEN_KEY, info.latest); } catch (e) {}
        toast('发现新版本 v' + info.latest + '，点右下角版本号即可升级', 'ok');
      }
    }
    return info;
  } catch (e) {
    if (sub) sub.textContent = '检查失败：' + e.message;
    if ($('#ubNotes')) $('#ubNotes').textContent = '也可以直接打开发布页手动下载：github.com/jianbaobao/NovelStudio/releases';
    const ver = $('#sbVersion');
    if (ver) ver.title = '检查更新失败，点击重试';
    return null;
  }
}

async function downloadAndInstall() {
  const btn = $('#ubInstall');
  const bar = $('#ubProgress');
  const fill = $('#ubBar');
  const txt = $('#ubBarText');
  btn.disabled = true;
  btn.textContent = '下载中…';
  bar.hidden = false;
  const ver = $('#sbVersion');
  if (ver) ver.classList.add('updating');
  try {
    const res = await invoke('update:download');
    if (fill) fill.style.width = '100%';
    if (txt) txt.textContent = '已完成';
    const ok = await dialogConfirm('下载完成（' + Math.round(res.size / 1048576) + ' MB），现在开始安装？程序会自动退出，安装完成后请重新打开。');
    if (!ok) { btn.disabled = false; btn.textContent = '下载并安装'; if (ver) ver.classList.remove('updating'); return; }
    await invoke('update:install', { file: res.file });
    toast('正在安装，程序即将退出…', 'ok');
    setTimeout(function () { invoke('app:quit').catch(function () {}); }, 1200);
  } catch (e) {
    toast('升级失败：' + e.message, 'err');
    btn.disabled = false;
    btn.textContent = '重试下载';
    if (ver) ver.classList.remove('updating');
  }
}

async function dialogConfirm(text) {
  return new Promise(function (resolve) {
    const mask = $('#modalMask');
    const modal = $('#modal');
    modal.innerHTML = '<h3>确认</h3><p style="font-size:12.5px;line-height:1.9;color:#b7bed6">' + escapeHtml(text) + '</p>' +
      '<div class="row-actions"><button class="btn ghost" id="mcNo">稍后</button><button class="btn primary" id="mcYes">立即安装</button></div>';
    mask.hidden = false;
    $('#mcNo').onclick = function () { mask.hidden = true; resolve(false); };
    $('#mcYes').onclick = function () { mask.hidden = true; resolve(true); };
  });
}

async function wireUpdate() {
  const ver = $('#sbVersion');
  if (ver) ver.onclick = openUpdateModal;
  const close = $('#ubClose');
  if (close) close.onclick = closeUpdateModal;
  const mask = $('#updateMask');
  if (mask) mask.addEventListener('click', function (e) { if (e.target === mask) closeUpdateModal(); });
  const install = $('#ubInstall');
  if (install) install.onclick = downloadAndInstall;
  const rel = $('#ubRelease');
  if (rel) rel.onclick = function () {
    const info = state.update || {};
    invoke('update:openRelease', { url: info.page || '' });
  };
  const folder = $('#ubFolder');
  if (folder) folder.onclick = function () { invoke('update:openFolder'); };

  window.api.on('update:progress', function (p) {
    if (!p) return;
    const fill = $('#ubBar');
    const txt = $('#ubBarText');
    if (fill) fill.style.width = (p.pct || 0) + '%';
    if (txt) txt.textContent = (p.pct || 0) + '%';
  });

  // 启动后静默检查一次（不打扰用户）
  setTimeout(function () { runUpdateCheck('silent'); }, 4500);
}

/* ---------------- AI 服务商 ---------------- */
async function loadPresets() {
  if (state.presets) return state.presets;
  try { state.presets = await invoke('ai:presets'); } catch (e) { state.presets = []; }
  return state.presets;
}

function currentProvider() {
  if (!state.providers || !state.providers.length) return null;
  return state.providers.find(function (p) { return p.id === state.providerId; }) || state.providers[0];
}

function renderProviders() {
  const sel = $('#aiProviderSelect');
  if (!sel) return;
  if (!state.providers || !state.providers.length) state.providers = [];
  sel.innerHTML = state.providers.map(function (p) {
    return '<option value="' + escapeHtml(p.id) + '"' + (p.id === state.providerId ? ' selected' : '') + '>' +
      escapeHtml((p.name || p.id) + (p.apiKey ? '' : ' · 未配置 Key')) + '</option>';
  }).join('');
  const cur = currentProvider();
  if (!cur) return;
  $('#aiName').value = cur.name || '';
  $('#aiProtocol').value = cur.protocol || 'openai';
  $('#aiBase').value = cur.baseUrl || '';
  $('#aiModel').value = cur.model || '';
  $('#aiKey').value = cur.apiKey || '';
  renderModelChips(cur);
}

function mergedModels(cur) {
  const preset = (state.presets || []).find(function (p) { return p.id === (cur.preset || cur.id); });
  const presetModels = (preset && preset.models) || [];
  const fetched = (state.fetched && cur && state.fetched.key === cur.id) ? state.fetched.models : [];
  const out = [];
  fetched.concat(presetModels).forEach(function (m) { if (m && out.indexOf(m) < 0) out.push(m); });
  return out;
}

function renderModelChips(cur) {
  const preset = (state.presets || []).find(function (p) { return p.id === (cur.preset || cur.id); });
  const box = $('#aiModelChips');
  const dl = $('#aiModelList');
  const models = mergedModels(cur);
  if (dl) dl.innerHTML = models.map(function (m) { return '<option value="' + escapeHtml(m) + '">'; }).join('');
  if (!box) return;
  box.innerHTML = models.length
    ? models.map(function (m) { return '<button class="model-chip" data-model="' + escapeHtml(m) + '">' + escapeHtml(m) + '</button>'; }).join('')
    : '<span class="hint">' + escapeHtml((preset && preset.note) || '填 Base URL 与模型名即可，任何 OpenAI 兼容服务都能用') + '</span>';
  $$('.model-chip', box).forEach(function (b) {
    b.onclick = function () { $('#aiModel').value = b.dataset.model; patchCurrentProvider(); };
  });
}

function patchCurrentProvider() {
  const cur = currentProvider();
  if (!cur) return;
  cur.name = $('#aiName').value.trim();
  cur.protocol = $('#aiProtocol').value;
  cur.baseUrl = $('#aiBase').value.trim();
  cur.model = $('#aiModel').value.trim();
  cur.apiKey = $('#aiKey').value.trim();
  updateEngineBadge();
  const sel = $('#aiProviderSelect');
  if (sel) {
    const opt = sel.querySelector('option[value="' + cur.id + '"]');
    if (opt) opt.textContent = (cur.name || cur.id) + (cur.apiKey ? '' : ' · 未配置 Key');
  }
}

async function addProvider() {
  const presets = await loadPresets();
  const mask = $('#modalMask');
  const modal = $('#modal');
  modal.innerHTML = '<h3>新增 AI 服务商</h3>' +
    '<div class="field"><label>选择预设（可稍后改成任意 OpenAI 兼容端点）</label>' +
    '<select class="input" id="presetSel">' + presets.map(function (p) {
      return '<option value="' + escapeHtml(p.id) + '">' + escapeHtml(p.name) + (p.note ? ' · ' + escapeHtml(p.note) : '') + '</option>';
    }).join('') + '</select></div>' +
    '<div class="row-actions"><button class="btn ghost" id="mCancel">取消</button><button class="btn primary" id="mOk">添加</button></div>';
  mask.hidden = false;
  $('#mCancel').onclick = function () { mask.hidden = true; };
  $('#mOk').onclick = function () {
    const id = $('#presetSel').value;
    const preset = presets.find(function (p) { return p.id === id; }) || presets[presets.length - 1];
    let nid = preset.id;
    let k = 2;
    while (state.providers.some(function (p) { return p.id === nid; })) { nid = preset.id + '_' + (k++); }
    const p = { id: nid, preset: preset.id, name: preset.name, protocol: preset.protocol, baseUrl: preset.baseUrl, apiKey: '', model: (preset.models && preset.models[0]) || '' };
    state.providers.push(p);
    state.providerId = p.id;
    mask.hidden = true;
    renderProviders();
    updateEngineBadge();
    toast('已添加「' + preset.name + '」，填好 Key 后点「保存设置」', 'ok');
  };
}

function removeProvider() {
  if (state.providers.length <= 1) { toast('至少保留一个服务商', 'err'); return; }
  const cur = currentProvider();
  state.providers = state.providers.filter(function (p) { return p.id !== cur.id; });
  state.providerId = state.providers[0].id;
  renderProviders();
  updateEngineBadge();
  toast('已删除「' + (cur.name || cur.id) + '」', 'ok');
}

/** 从服务商拉取可用模型（silent=true 时不打扰用户，只在后台刷新 chips） */
async function pullModels(silent) {
  const cur = currentProvider();
  if (!cur) return;
  patchCurrentProvider();
  if (!cur.baseUrl) { if (!silent) toast('先填 Base URL', 'err'); return; }
  const btn = $('#btnAiModels');
  const note = $('#aiModelCount');
  const old = btn ? btn.textContent : '';
  if (btn && !silent) { btn.disabled = true; btn.textContent = '拉取中…'; }
  try {
    const r = await invoke('ai:models', { provider: cur });
    state.fetched = { key: cur.id, models: r.models || [] };
    renderModelChips(cur);
    if (note) note.textContent = '已拉取 ' + r.count + ' 个' + (r.cached ? '（缓存）' : '');
    if (!silent) toast('拉取到 ' + r.count + ' 个模型，点下面标签即可选', 'ok');
    // 当前模型不在列表里就自动选第一个
    if (!cur.model && state.fetched.models.length) {
      cur.model = state.fetched.models[0];
      $('#aiModel').value = cur.model;
    }
  } catch (e) {
    if (note) note.textContent = '';
    if (!silent) toast('拉取失败：' + e.message, 'err');
  } finally {
    if (btn && !silent) { btn.disabled = false; btn.textContent = old || '拉取'; }
  }
}

async function testProvider() {
  const cur = currentProvider();
  if (!cur) return;
  patchCurrentProvider();
  const out = $('#aiTestResult');
  out.className = 'hint';
  out.textContent = '测试中…';
  try {
    const r = await invoke('ai:test', { provider: cur });
    out.className = 'hint ok';
    out.textContent = '✓ ' + (r.provider || cur.name) + ' · ' + r.model + ' · ' + r.ms + 'ms · 回复「' + r.reply + '」';
    pullModels(true);
  } catch (e) {
    out.className = 'hint err';
    out.textContent = '✗ ' + e.message;
  }
}

/* ---------------- 平台与选择器 ---------------- */
const SEL_FIELDS = [
  ['bookName', '书名'],
  ['synopsis', '简介'],
  ['protagonist', '主角'],
  ['tags', '标签'],
  ['newBook', '新建作品入口'],
  ['submitBook', '提交作品'],
  ['createSubmit', '创建作品按钮'],
  ['chapterTitle', '章节名'],
  ['content', '正文编辑区'],
  ['newChapterBtn', '新建章节'],
  ['saveBtn', '保存草稿'],
  ['publishBtn', '发布按钮'],
];

async function renderSitePanel() {
  try { state.sites = await invoke('site:state'); } catch (e) { state.sites = {}; }
  const cfg = (state.sites && state.sites[state.siteKey]) || {};
  $('#siteName').value = cfg.name || '';
  $('#siteBase').value = cfg.baseUrl || '';
  $('#siteLogin').value = cfg.loginPath || '';
  $('#siteWorkbench').value = cfg.workbenchPath || '';
  const coverEl = $('#coverPath');
  if (coverEl) coverEl.value = (state.settings && state.settings.publish && state.settings.publish.cover) || '';
  const sels = cfg.selectors || {};
  const table = $('#selTable');
  table.innerHTML = SEL_FIELDS.map(function (f) {
    const kind = f[0], label = f[1];
    const val = sels[kind] || (kind === 'content' ? (sels.chapterContent || '') : '') || '';
    return '<div class="sel-row' + (val ? ' ok' : '') + '" data-kind="' + kind + '">' +
      '<span class="sr-label">' + label + '</span>' +
      '<input id="sel-' + kind + '" placeholder="留空=启发式定位" value="' + escapeHtml(val) + '">' +
      '<button class="mini-btn rec" data-act="rec">录制</button>' +
      '<button class="mini-btn" data-act="test">测试</button>' +
    '</div>';
  }).join('');
  $$('#selTable .sel-row').forEach(function (row) {
    const kind = row.dataset.kind;
    row.querySelector('[data-act="rec"]').onclick = function () { recordSelector(kind); };
    row.querySelector('[data-act="test"]').onclick = function () { testSelector(kind, false); };
    row.querySelector('input').onchange = function () { saveSiteCfg(true); };
  });
  $('#siteHint').textContent = cfg.selectors && Object.keys(cfg.selectors).filter(function (k) { return cfg.selectors[k]; }).length
    ? ('已配置 ' + Object.keys(cfg.selectors).filter(function (k) { return cfg.selectors[k]; }).length + ' 个选择器')
    : '当前全部走启发式定位';
}

async function saveSiteCfg(silent) {
  const selectors = {};
  SEL_FIELDS.forEach(function (f) {
    const el = $('#sel-' + f[0]);
    if (el && el.value.trim()) selectors[f[0]] = el.value.trim();
  });
  const cfg = {
    name: $('#siteName').value.trim(),
    baseUrl: $('#siteBase').value.trim(),
    loginPath: $('#siteLogin').value.trim() || '/',
    workbenchPath: $('#siteWorkbench').value.trim() || '/',
    enabled: true,
    selectors: selectors,
  };
  try {
    await invoke('site:save', { site: state.siteKey, cfg: cfg });
    state.settings = await invoke('settings:get');
    if (!silent) toast('平台配置已保存', 'ok');
    renderSitePanel();
  } catch (e) { toast('保存失败：' + e.message, 'err'); }
}

async function recordSelector(kind) {
  const label = (SEL_FIELDS.find(function (f) { return f[0] === kind; }) || [])[1] || kind;
  setBrowserOpen(true);
  toast('请在右侧浏览器中点击「' + label + '」对应的元素（Esc 取消）');
  try {
    const res = await invoke('site:pick', { site: state.siteKey, kind: kind });
    if (!res || !res.ok) { toast('已取消录制'); return; }
    const input = $('#sel-' + kind);
    if (input) input.value = res.selector;
    toast('已录制：' + res.selector.slice(0, 70), 'ok');
    await testSelector(kind, true);
    await saveSiteCfg(true);
  } catch (e) { toast('录制失败：' + e.message, 'err'); }
}

async function testSelector(kind, silent) {
  const input = $('#sel-' + kind);
  const selector = input ? input.value.trim() : '';
  const row = input ? input.closest('.sel-row') : null;
  if (!selector) { if (!silent) toast('先录制或填写选择器', 'err'); return; }
  try {
    const res = await invoke('site:test', { site: state.siteKey, kind: kind, selector: selector });
    if (row) { row.classList.toggle('ok', !!res.ok); row.classList.toggle('bad', !res.ok); }
    if (!silent) toast(res.ok ? ('命中 <' + (res.tag || '?') + '>') : ('未命中：' + (res.reason || '')), res.ok ? 'ok' : 'err');
  } catch (e) { if (!silent) toast('测试失败：' + e.message, 'err'); }
}

/* ---------------- 章节自动保存 ---------------- */
let saveTimer = 0;
function markChapterDirty() {
  state.dirty = true;
  const st = $('#chapterStatus');
  if (st && state.project) st.textContent = '未保存…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(function () { saveChapter(true); }, 1200);
}

async function saveChapter(silent) {
  if (!state.project || state.chapterIndex == null) return;
  clearTimeout(saveTimer);
  const title = $('#chapterTitle').value;
  const content = $('#chapterBody').value;
  const words = content.replace(/\s/g, '').length;
  const cur = state.project.chapters.find(function (c) { return c.index === state.chapterIndex; });
  if (cur) { cur.title = title; cur.content = content; cur.words = words; }
  try {
    await invoke('project:update', {
      id: state.project.id,
      patch: { chapters: state.project.chapters.map(function (c) {
        return c.index === state.chapterIndex ? Object.assign({}, c, { title: title, content: content, words: words }) : c;
      }) },
    });
    state.dirty = false;
    if (!silent) toast('章节已保存', 'ok');
    const item = $$('#chapterList .chapter-item').find(function (el) { return Number(el.dataset.index) === state.chapterIndex; });
    if (item) {
      const t = item.querySelector('.ci-title');
      if (t) t.textContent = '第' + state.chapterIndex + '章 ' + (title || '未命名');
      const w = item.querySelector('.ci-meta span');
      if (w) w.textContent = words + ' 字';
    }
    const st = $('#chapterStatus');
    if (st) { st.textContent = '已保存'; st.className = 'chip-status ok'; }
  } catch (e) { if (!silent) toast('保存失败：' + e.message, 'err'); }
}

function appendShotChip(path, index) {
  const box = $('#shotStrip');
  if (!box) return;
  const chip = document.createElement('button');
  chip.className = 'shot-chip';
  chip.textContent = '截图 · 第' + (index || '?') + '章';
  chip.onclick = function () { showShot(path); };
  box.appendChild(chip);
}

/* ---------------- 失败截图预览 ---------------- */
async function showShot(path) {
  try {
    const dataUrl = await invoke('app:readImage', path);
    if (!dataUrl) return;
    const mask = $('#modalMask');
    const modal = $('#modal');
    modal.innerHTML = '<h3>失败现场截图</h3><img src="' + dataUrl + '" style="width:100%;border-radius:10px;border:1px solid var(--line)">' +
      '<div class="row-actions"><button class="btn ghost" id="shotClose">关闭</button></div>';
    mask.hidden = false;
    $('#shotClose').onclick = function () { mask.hidden = true; };
  } catch (e) { toast('截图读取失败', 'err'); }
}

/* ---------------- 事件绑定 ---------------- */
function bind() {
  $$('.rail-btn').forEach(b => b.onclick = () => switchView(b.dataset.view));
  $('#projectPicker').onclick = (e) => { e.stopPropagation(); $('#projectPop').classList.toggle('open'); };
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.project-picker')) $('#projectPop').classList.remove('open');
  });

  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); newProjectDialog(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveSettings(); }
  });

  $('#btnOpenDb').onclick = () => invoke('db:openWindow');
  $('#btnOpenDb2').onclick = () => invoke('db:openWindow');
  $('#btnOpenData').onclick = () => invoke('app:openDataDir');
  $('#btnBrowserToggle').onclick = () => { setBrowserOpen(!document.body.classList.contains('browser-open')); };

  $('#btnPlan').onclick = () => startJob(jobPayload('plan', { outlineCount: 12 }));
  const btnLogCopy = $('#jobLogCopy');
  if (btnLogCopy) btnLogCopy.onclick = async () => {
    const box = $('#jobLog');
    const text = Array.prototype.map.call(box.querySelectorAll('.job-log-line'), (r) => r.textContent).join(String.fromCharCode(10));
    try { await navigator.clipboard.writeText(text); toast('日志已复制', 'ok'); } catch (e) { toast('复制失败：' + e.message, 'err'); }
  };
  const btnLogClear = $('#jobLogClear');
  if (btnLogClear) btnLogClear.onclick = () => { const box = $('#jobLog'); box.innerHTML = '<div class="job-log-empty">日志已清空</div>'; };
  const exportLogBtn = $('#jobLogExport');
  if (exportLogBtn) exportLogBtn.onclick = async () => {
    try {
      const box = $('#jobLog');
      const text = box ? box.innerText : '';
      if (!text || text.trim().length < 5) { toast('还没有日志可导出', 'err'); return; }
      const r = await invoke('diag:exportLog', { text: text });
      toast('日志已导出：' + r.file, 'ok');
    } catch (e) { toast('导出日志失败：' + e.message, 'err'); }
  };

  const diagBtn = $('#btnDiag');
  if (diagBtn) diagBtn.onclick = async () => {
    const out = $('#diagOut');
    out.textContent = '检测中…';
    try {
      const r = await invoke('diag:run');
      out.innerHTML = r.items.map(function (i) {
        return '<div style="display:flex;gap:8px;align-items:flex-start;margin:2px 0">' +
          '<span style="color:' + (i.ok ? 'var(--ok,#4ade80)' : 'var(--err,#f87171)') + '">' + (i.ok ? '✓' : '✗') + '</span>' +
          '<span><b>' + i.name + '</b> · ' + i.detail + '</span></div>';
      }).join('') + '<div style="margin-top:6px">通过 ' + r.okCount + ' / ' + r.total + '</div>';
    } catch (e) {
      out.textContent = '自检失败：' + e.message;
    }
  };

  const cleanDraftsBtn = $('#btnCleanDrafts');
  if (cleanDraftsBtn) cleanDraftsBtn.onclick = async () => {
    cleanDraftsBtn.disabled = true;
    const old = cleanDraftsBtn.textContent;
    cleanDraftsBtn.textContent = '清理中…';
    try {
      const r = await invoke('platform:cleanDrafts', {
        keywords: ['墨引自检', '未命名草稿', '测试'],
        projectId: state.project && state.project.id,
      });
      if (r && r.ok) toast('已删除 ' + r.deleted.length + ' 篇测试草稿', 'ok');
      else toast((r && r.why) || '没有可清理的测试草稿');
    } catch (e) { toast('清理失败：' + e.message, 'err'); }
    cleanDraftsBtn.disabled = false;
    cleanDraftsBtn.textContent = old;
  };

  const pickCover = $('#btnPickCover');
  if (pickCover) pickCover.onclick = async () => {
    try {
      const r = await invoke('cover:pick');
      if (r && r.ok) { $('#coverPath').value = r.file; toast('已选择封面', 'ok'); }
    } catch (e) { toast('选择封面失败：' + e.message, 'err'); }
  };

  const recBtn = $('#btnMacroRec');
  const stopBtn = $('#btnMacroStop');
  if (recBtn) recBtn.onclick = async () => {
    try {
      const r = await invoke('macro:start');
      recBtn.hidden = true; stopBtn.hidden = false;
      toast('开始录制（' + (r.site || '') + '）：请手动走一遍，完成后点「停止录制」');
    } catch (e) { toast('录制失败：' + e.message, 'err'); }
  };
  if (stopBtn) stopBtn.onclick = async () => {
    try {
      const r = await invoke('macro:stop');
      stopBtn.hidden = true; recBtn.hidden = false;
      toast('已保存 ' + r.steps + ' 步到 ' + r.file, 'ok');
    } catch (e) { toast('保存失败：' + e.message, 'err'); }
  };
  const runBtn = $('#btnMacroRun');
  if (runBtn) runBtn.onclick = async () => {
    try {
      const r = await invoke('macro:run');
      toast('回放：' + r.ok + '/' + r.steps + ' 步成功', r.ok === r.steps ? 'ok' : 'err');
    } catch (e) { toast('回放失败：' + e.message, 'err'); }
  };
  $('#btnCreateBook').onclick = () => { setBrowserOpen(true); startJob(jobPayload('book')); };
  $('#btnWriteOnly').onclick = () => startJob(jobPayload('write'));
  $('#btnAutopilot').onclick = () => { setBrowserOpen(true); startJob(jobPayload('autopilot')); };
  let stopTimer = null;
  $('#btnStop').onclick = async () => {
    const btn = $('#btnStop');
    if (!state.jobId) return;
    if (btn.dataset.force === '1') {
      await invoke('job:forceStop', state.jobId);
      btn.dataset.force = '0';
      btn.textContent = '停止';
      toast('已强制结束', 'ok');
      return;
    }
    btn.disabled = true;
    btn.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-pause"/></svg>正在停止…';
    await invoke('job:cancel', state.jobId);
    toast('已请求停止，正在中断当前输出…');
    // 4 秒还没停下，就把按钮变成「强制结束」，让用户有兜底
    clearTimeout(stopTimer);
    stopTimer = setTimeout(function () {
      if (state.job && state.job.status === 'running') {
        btn.disabled = false;
        btn.dataset.force = '1';
        btn.innerHTML = '<svg viewBox="0 0 24 24"><use href="#i-pause"/></svg>强制结束';
      }
    }, 4000);
  };

  $$('.step').forEach(b => b.onclick = () => {
    const input = $('#chaptersPerRun');
    const v = Math.max(1, Math.min(200, Number(input.value) + Number(b.dataset.step)));
    input.value = v;
  });
  // 注意：「抽卡」按钮也是 .chip，但它没有 data-dir，不能让它把输入框写成 "undefined"
  $$('#directionChips .chip').forEach(c => {
    if (!c.dataset.dir) return;
    c.onclick = () => { $('#direction').value = c.dataset.dir; };
  });

  $('#btnSaveMeta').onclick = async () => {
    if (!state.project) return;
    const patch = {
      meta: {
        title: $('#metaTitle').value, genre: $('#metaGenre').value,
        tags: $('#metaTags').value.split(/[,，]/).map(s => s.trim()).filter(Boolean),
        synopsis: $('#metaSynopsis').value,
        protagonist: { name: $('#pName').value, identity: $('#pIdentity').value, personality: $('#pPersonality').value, goal: $('#pGoal').value },
        goldenFinger: $('#metaGolden').value, tone: $('#metaTone').value, worldview: $('#metaWorld').value,
      },
    };
    await invoke('project:update', { id: state.project.id, patch: patch });
    await refreshProject();
    toast('设定已保存', 'ok');
  };
  $('#btnRegenMeta').onclick = async () => {
    if (!state.project) return;
    await startJob(jobPayload('plan', { outlineCount: 12 }));
    toast('已开始重新生成设定');
  };

  $('#chapterSearch').oninput = () => renderChapters();
  $('#btnExportProject').onclick = async () => {
    if (!state.project) return toast('请先选择作品', 'err');
    try {
      const res = await invoke('project:export', { id: state.project.id });
      toast('已导出 ' + res.count + ' 章到 ' + res.dir, 'ok');
      invoke('app:openPath', res.dir).catch(() => {});
    } catch (e) { toast('导出失败：' + e.message, 'err'); }
  };
  $('#btnSaveChapter').onclick = () => saveChapter(false);
  $('#chapterBody').addEventListener('input', () => {
    $('#chapterWords').textContent = $('#chapterBody').value.replace(/\s/g, '').length + ' 字';
    markChapterDirty();
  });
  $('#chapterTitle').addEventListener('input', () => markChapterDirty());
  $('#btnPublishChapter').onclick = () => {
    if (state.chapterIndex == null) return toast('请选择章节', 'err');
    setBrowserOpen(true);
    startJob(jobPayload('publish', { chaptersPerRun: 1, onlyIndex: state.chapterIndex, fillBookMeta: true }));
  };

  const btnCheck = $('#btnCheckChapter');
  if (btnCheck) btnCheck.onclick = runQualityCheck;

  wireUpdate();

  // 首次启动引导
  const skip = $('#obSkip');
  if (skip) {
    skip.onclick = function () { hideOnboard(true); };
    $('#obOffline').onclick = function () { obStep1Next(true); };
    $('#obNext1').onclick = function () { obStep1Next(false); };
    $('#obTest').onclick = obTestConnection;
    $('#obPull').onclick = obPullModels;
    $('#obBack2').onclick = function () { ob.step = 1; renderObStep(); };
    $('#obNext2').onclick = obStep2Next;
    $('#obRunSandbox').onclick = obWriteFirstChapter;
    $('#obRunStudio').onclick = function () { hideOnboard(true); };
    $$('#obChips .chip').forEach(function (c) {
      c.onclick = function () { $('#obDirection').value = c.dataset.dir; };
    });
  }

  ['#aiName', '#aiBase', '#aiModel', '#aiKey'].forEach(function (sel) {
    const el = $(sel);
    if (el) el.addEventListener('input', patchCurrentProvider);
  });
  const proto = $('#aiProtocol');
  if (proto) proto.addEventListener('change', patchCurrentProvider);
  const psel = $('#aiProviderSelect');
  if (psel) psel.onchange = function () {
    state.providerId = psel.value;
    renderProviders();
    updateEngineBadge();
    // 切到有 Key 的服务商时自动拉一次模型（静默）
    const cur = currentProvider();
    if (cur && cur.apiKey && cur.baseUrl) pullModels(true);
  };
  $('#btnAiAdd').onclick = addProvider;
  $('#btnAiRemove').onclick = removeProvider;
  $('#btnAiTest').onclick = testProvider;
  const btnModels = $('#btnAiModels');
  if (btnModels) btnModels.onclick = function () { pullModels(false); };

  $$('.site-tab').forEach(t => t.onclick = () => {
    state.siteKey = t.dataset.site;
    $$('.site-tab').forEach(x => x.classList.toggle('active', x === t));
    renderSitePanel();
  });
  $('#btnSiteSave').onclick = () => saveSiteCfg(false);
  $('#btnSiteOpen').onclick = async () => {
    setBrowserOpen(true);
    try { await invoke('site:open', { site: state.siteKey }); toast('已在浏览器中打开该站点', 'ok'); }
    catch (e) { toast('打开失败：' + e.message, 'err'); }
  };

  $('#btnOpenFanqie').onclick = () => openSite('fanqie');
  $('#btnOpenQimao').onclick = () => openSite('qimao');
  if ($('#btnOpenMock')) $('#btnOpenMock').hidden = true;
  $('#btnBrowserDevtools').onclick = () => invoke('browser:devtools');
  if ($('#btnMockReset')) $('#btnMockReset').hidden = true;

  $('#btnGo').onclick = () => { const u = $('#urlInput').value.trim(); if (u) invoke('browser:navigate', u); };
  $('#urlInput').onkeydown = (e) => { if (e.key === 'Enter') { const u = $('#urlInput').value.trim(); if (u) invoke('browser:navigate', u); } };
  $('#btnBack').onclick = () => invoke('browser:back');
  $('#btnFwd').onclick = () => invoke('browser:forward');
  $('#btnReload').onclick = () => invoke('browser:reload');
  const btnAnalyze = $('#btnAnalyze');
  if (btnAnalyze) btnAnalyze.onclick = async function () {
    try {
      const r = await invoke('browser:analyze');
      toast('已导出页面结构：' + r.fields + ' 个字段 / ' + r.clicks + ' 个可点元素', 'ok');
      await invoke('app:openPath', r.file);
    } catch (e) { toast('分析失败：' + e.message, 'err'); }
  };
  $('#btnCloseBrowser').onclick = () => setBrowserOpen(false);
  const scrim = $('#browserScrim');
  if (scrim) scrim.onclick = () => setBrowserOpen(false);

  $('#btnSaveSettings').onclick = saveSettings;
  $('#btnReindex').onclick = async () => { await invoke('db:reindex'); toast('索引已重建', 'ok'); renderDbStats(); };

  bindBrowserSplitter();
  // 窗口拉伸、侧栏折叠、拖动面板宽度都会改变宿主区域，统一在这里重算
  window.addEventListener('resize', onLayoutChange);
  new ResizeObserver(scheduleBounds).observe($('#browserHost'));
  new ResizeObserver(onLayoutChange).observe($('#workspace'));
}

/* ---------------- 启动 ---------------- */
async function boot() {
  state.init = await invoke('app:init');
  state.settings = state.init.settings;
  state.projects = state.init.projects;
  // 恢复上次拖出来的面板宽度（没有就用默认比例）
  bpWidth = Math.max(0, Math.round(Number((state.settings.ui && state.settings.ui.browserPaneWidth) || 0)));
  $('#sbVersion').textContent = 'v' + state.init.version;
  await loadPresets();
  fillSettings();
  bind();
  renderProjects();
  if (state.projects.length) {
    const last = state.settings.ui.lastProjectId;
    await selectProject(state.projects.some(p => p.id === last) ? last : state.projects[0].id);
  }
  const bs = await invoke('browser:state');
  onBrowserState(bs);
  renderDbStats();
  renderSitePanel();
  const bm = $('#batchMode');
  if (bm) bm.value = (state.settings.writing && state.settings.writing.batchMode) || 'each';
  if (bm) bm.onchange = () => invoke('settings:set', { writing: { batchMode: bm.value } }).catch(() => {});
  switchView(state.settings.ui.lastView || 'studio');
  setBrowserOpen(!!state.settings.ui.browserOpen);
  if ($('#sbMock')) $('#sbMock').hidden = true;

  state.sessionUsage = loadSessionUsage();
  renderSessionUsage();

  const needOnboard = state.settings.ui.onboarded !== true && state.projects.length === 0;
  if (needOnboard) showOnboard();

  window.api.on('job:update', onJobUpdate);
  window.api.on('job:event', onJobEvent);
  window.api.on('browser:state', onBrowserState);
  window.api.on('log:line', (l) => { $('#statusText').textContent = '[' + l.scope + '] ' + l.msg; });
  window.api.on('db:changed', () => renderDbStats());
  // 中文菜单命令：按按钮文案找到对应入口，复用界面上的逻辑
  window.api.on('menu:command', (cmd) => {
    const all = Array.prototype.slice.call(document.querySelectorAll('button'));
    const pick = (txt) => all.find((b) => (b.textContent || '').trim().indexOf(txt) >= 0);
    if (cmd === 'new-project') {
      const b = pick('新建作品') || pick('新建');
      if (b) b.click();
    } else if (cmd === 'check-update') {
      const b = pick('检查更新') || pick('更新');
      if (b) b.click(); else toast('当前已是最新版本', 'ok');
    } else if (cmd === 'backup') {
      if (state.project) invoke('project:export', state.project.id).then(() => toast('备份已导出', 'ok')).catch((e) => toast('导出失败：' + e.message, 'err'));
    }
  });
  window.api.on('settings:changed', (s) => {
    if (!s) return;
    state.settings = s;
    updateEngineBadge();
    // 站点配置可能被选择器录制/外部修改，刷新平台面板
    const panel = $('#selTable');
    if (panel && !panel.contains(document.activeElement)) renderSitePanel();
  });
  window.api.on('project:changed', async (e) => {
    if (e && e.id === (state.project && state.project.id) && e.type !== 'chapter') return;
  });
  $('#statusText').textContent = '就绪';
}

// 供自动化测试与高级调试使用（无副作用）
window.__ns = {
  selectProject: selectProject,
  saveChapter: saveChapter,
  renderSitePanel: renderSitePanel,
  switchView: switchView,
  state: state,
  // 适配自检：把「面板实际占多大 / 推给主进程的 bounds 是多少」一次说清楚
  browserLayout: function () {
    const pane = $('#browserPane');
    const host = $('#browserHost');
    const ws = $('#workspace');
    const pr = pane ? pane.getBoundingClientRect() : null;
    const hr = host ? host.getBoundingClientRect() : null;
    const box = function (r) {
      return r ? { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) } : null;
    };
    return {
      open: !!pane && pane.offsetParent !== null,
      stacked: bpStacked(),
      paneWidth: pr ? Math.round(pr.width) : 0,
      workspaceWidth: ws ? ws.clientWidth : 0,
      paneRect: box(pr),
      hostRect: box(hr),
      sentBounds: lastBoundsKey,
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio },
    };
  },
};

boot().catch(e => { document.body.innerHTML = '<pre style="color:#f88;padding:20px">启动失败：' + e.message + '</pre>'; });

/* ================== 语音指令（像对话一样操作） ================== */
(function initVoice() {
  const box = document.getElementById('voiceBar');
  if (!box) return;
  const input = document.getElementById('voiceText');
  const micBtn = document.getElementById('voiceMic');
  const sendBtn = document.getElementById('voiceSend');
  const out = document.getElementById('voiceOut');
  let rec = null;
  let listening = false;

  function say(msg, kind) {
    out.textContent = msg;
    out.style.color = kind === 'err' ? 'var(--err,#f87171)' : (kind === 'ok' ? 'var(--ok,#4ade80)' : '');
    out.hidden = false;
  }

  async function exec(raw) {
    if (!raw || !raw.trim()) return;
    let res;
    try { res = await invoke('voice:parse', { text: raw }); }
    catch (e) { say('解析失败：' + e.message, 'err'); return; }
    const intent = res.intent;
    const args = res.args || {};
    say('🎤 ' + raw + ' → ' + (res.reply || intent));

    const clickNav = function (view) {
      const b = document.querySelector('.rail-btn[data-view="' + view + '"]');
      if (b) b.click();
    };
    try {
      switch (intent) {
        case 'open_fanqie': {
          clickNav('browser');
          const b = document.getElementById('btnOpenFanqie'); if (b) b.click();
          break;
        }
        case 'open_qimao': {
          clickNav('browser');
          const b = document.getElementById('btnOpenQimao'); if (b) b.click();
          break;
        }
        case 'stop': {
          const b = document.getElementById('btnStop'); if (b && !b.disabled) b.click();
          break;
        }
        case 'clean_drafts': {
          clickNav('settings');
          const b = document.getElementById('btnCleanDrafts'); if (b) b.click();
          break;
        }
        case 'diag': {
          clickNav('settings');
          const b = document.getElementById('btnDiag'); if (b) b.click();
          break;
        }
        case 'export_log': {
          const b = document.getElementById('jobLogExport'); if (b) b.click();
          break;
        }
        case 'set_chapters': {
          clickNav('studio');
          const el = document.getElementById('chaptersPerRun');
          if (el && args.count) { el.value = String(args.count); el.dispatchEvent(new Event('change', { bubbles: true })); say('章节数已设为 ' + args.count, 'ok'); }
          break;
        }
        case 'set_platform': {
          clickNav('studio');
          const el = document.getElementById('platform');
          if (el && args.platform) { el.value = args.platform; el.dispatchEvent(new Event('change', { bubbles: true })); say('平台已切到 ' + (args.platform === 'qimao' ? '七猫' : '番茄'), 'ok'); }
          break;
        }
        case 'set_speed': {
          const el = document.getElementById('typingSpeed');
          if (el) {
            let v = Number(el.value) || 1.8;
            if (args.speed) v = args.speed;
            if (args.delta) v = Math.max(0.5, Math.min(10, v + args.delta));
            el.value = String(v); el.dispatchEvent(new Event('change', { bubbles: true }));
            say('打字速度 ' + v + '×', 'ok');
          }
          break;
        }
        case 'open_view': { clickNav(args.view); break; }
        case 'write_only': {
          clickNav('studio');
          const b = document.getElementById('btnWriteOnly'); if (b) b.click();
          break;
        }
        case 'publish_now': {
          clickNav('studio');
          const b = document.getElementById('btnAutopilot'); if (b) b.click();
          break;
        }
        case 'help': {
          const h = await invoke('voice:help'); say(h.text || '');
          break;
        }
        default:
          say('没听懂「' + raw + '」。说「帮助」可以听指令列表。', 'err');
      }
    } catch (e) { say('执行失败：' + e.message, 'err'); }
    input.value = '';
  }

  sendBtn && (sendBtn.onclick = function () { exec(input.value); });
  input && (input.onkeydown = function (e) { if (e.key === 'Enter') { e.preventDefault(); exec(input.value); } });

  micBtn && (micBtn.onclick = function () {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      say('这个环境没有内置语音识别。请按 Win+H 用 Windows 语音输入，把话打进上面的框再回车。', 'err');
      input.focus();
      return;
    }
    if (listening) { try { rec.stop(); } catch (e) {} return; }
    rec = new SR();
    rec.lang = 'zh-CN';
    rec.continuous = false;
    rec.interimResults = false;
    rec.onstart = function () { listening = true; micBtn.textContent = '🎙 正在听…'; say('请说话…'); };
    rec.onerror = function (e) {
      listening = false; micBtn.textContent = '🎤 语音';
      say('语音识别不可用（' + (e.error || '') + '）。请用 Win+H 语音输入到输入框。', 'err');
      input.focus();
    };
    rec.onend = function () { listening = false; micBtn.textContent = '🎤 语音'; };
    rec.onresult = function (ev) {
      const t = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : '';
      if (t) { input.value = t; exec(t); }
    };
    try { rec.start(); } catch (e) { say('无法启动语音：' + e.message, 'err'); }
  });

  // 全局快捷键：Ctrl+Shift+V 聚焦语音输入（随时说话）
  document.addEventListener('keydown', function (e) {
    if (e.ctrlKey && e.shiftKey && (e.key === 'V' || e.key === 'v')) {
      e.preventDefault();
      input.focus();
    }
  });
})();


/* ================== 后台运行开关 ================== */
(function initBackground() {
  const el = document.getElementById('bgRun');
  if (!el) return;
  (async function () {
    try {
      const st = await invoke('app:background', {});
      el.checked = !!(st && st.enabled);
    } catch (e) {}
  })();
  el.onchange = async function () {
    try {
      const st = await invoke('app:background', { enabled: !!el.checked });
      toast(el.checked ? '已开启后台运行：点 × 会隐藏到托盘，任务继续' : '已关闭后台运行：点 × 将直接退出', 'ok');
      el.checked = !!(st && st.enabled);
    } catch (e) { toast('设置失败：' + e.message, 'err'); }
  };
})();


/* ================== 一键重传失败章节 ================== */
(function initRetryFailed() {
  const btn = document.getElementById('btnRetryFailed');
  const badge = document.getElementById('retryFailedBadge');
  if (!btn) return;

  async function refreshBadge() {
    if (!state.project) { if (badge) badge.hidden = true; return; }
    try {
      const st = await invoke('publish:failedCount', { projectId: state.project.id });
      const n = (st && st.failed) || 0;
      if (badge) {
        badge.textContent = String(n);
        badge.hidden = n === 0;
      }
      btn.disabled = n === 0;
      btn.title = n > 0 ? ('有 ' + n + ' 章失败，点击只重传这些章节') : '没有失败的章节';
    } catch (e) {}
  }
  window.__refreshRetryBadge = refreshBadge;
  refreshBadge();

  btn.onclick = async function () {
    if (!state.project) { toast('请先选择作品', 'err'); return; }
    btn.disabled = true;
    try {
      const r = await invoke('publish:retryFailed', {
        projectId: state.project.id,
        platform: ($('#platform') || {}).value,
      });
      if (!r || !r.count) { toast('没有需要重传的章节', 'ok'); return; }
      toast('开始重传 ' + r.count + ' 章', 'ok');
      appendJobLog('开始重传失败的 ' + r.count + ' 章', 'info');
      startJobTicker();
    } catch (e) {
      toast('重传失败：' + e.message, 'err');
    } finally {
      setTimeout(refreshBadge, 1200);
    }
  };
})();


/* ================== 随机抽卡 ================== */
(function initGacha() {
  const btn = document.getElementById('btnGacha');
  const dir = document.getElementById('direction');
  if (!btn || !dir) return;
  let lastKey = '';
  btn.onclick = async function () {
    btn.disabled = true;
    try {
      const d = await invoke('ai:gacha');
      if (!d || !d.text) throw new Error('没抽到');
      lastKey = d.key || '';
      dir.value = d.text;
      dir.dispatchEvent(new Event('input', { bubbles: true }));
      toast('抽到：' + d.genre + ' · ' + d.role, 'ok');
    } catch (e) {
      toast('抽卡失败：' + e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };
})();

/* ================== 自动续传 ================== */
(function initResume() {
  const btn = document.getElementById('btnResume');
  const badge = document.getElementById('resumeBadge');
  if (!btn) return;

  async function refresh() {
    try {
      const st = await invoke('publish:resumeState');
      if (!st || !st.has) { btn.hidden = true; return; }
      btn.hidden = false;
      btn.title = '上次没传完：' + (st.platformTitle || '') + '，还剩 ' + st.remaining.length + ' 章（第 ' + st.remaining.join('、') + ' 章）';
      if (badge) { badge.textContent = String(st.remaining.length); badge.hidden = false; }
    } catch (e) { btn.hidden = true; }
  }
  window.__refreshResume = refresh;
  refresh();
  setInterval(refresh, 30000);

  btn.onclick = async function () {
    btn.disabled = true;
    try {
      const r = await invoke('publish:resume', {});
      toast('继续上传剩余 ' + r.count + ' 章', 'ok');
      appendJobLog('自动续传：剩余 ' + r.count + ' 章', 'info');
      startJobTicker();
    } catch (e) {
      toast('续传失败：' + e.message, 'err');
    } finally {
      setTimeout(function () { btn.disabled = false; refresh(); }, 1500);
    }
  };
})();

/* ================== 平台章节进度 ================== */
(function initProgress() {
  const btn = document.getElementById('btnCheckProgress');
  const out = document.getElementById('progressOut');
  if (!btn || !out) return;
  btn.onclick = async function () {
    btn.disabled = true;
    out.textContent = '检查中…';
    try {
      const r = await invoke('site:progress', { projectId: state.project && state.project.id });
      const pg = r.platform || {};
      const line = '平台共 ' + (pg.count || 0) + ' 章，最新第 ' + (pg.maxIndex || 0) + ' 章；本地最新第 ' + (r.localMax || 0) + ' 章 → ' +
        (r.gap ? ('还差 ' + r.gap + ' 章没上传') : '已追平最新章节');
      out.textContent = line;
      toast(r.gap ? ('还差 ' + r.gap + ' 章没上传') : '已追平最新章节', r.gap ? 'err' : 'ok');
    } catch (e) {
      out.textContent = '检查失败：' + e.message;
    } finally {
      btn.disabled = false;
    }
  };
})();

/* ================== 校准平台状态 ================== */
(function initSyncStatus() {
  const btn = document.getElementById('btnSyncStatus');
  const out = document.getElementById('progressOut');
  if (!btn) return;
  btn.onclick = async function () {
    btn.disabled = true;
    if (out) out.textContent = '读取后台章节列表…';
    try {
      const r = await invoke('publish:syncStatus', { projectId: state.project && state.project.id });
      const ch = r.changes || [];
      const back = ch.filter(function (c) { return c.from === 'published' && c.to === 'written'; });
      const adopt = ch.filter(function (c) { return c.to === 'published' && c.from !== 'published'; });
      const line = '后台共 ' + r.platformTotal + ' 章｜本地 ' + r.localTotal + ' 章｜纠正 ' + ch.length + ' 条' +
        (back.length ? '（其中 ' + back.length + ' 章本地写成已发布、后台其实没有）' : '') +
        (adopt.length ? '（' + adopt.length + ' 章后台有、本地补记为已发布）' : '');
      if (out) out.textContent = line;
      toast('校准完成：' + ch.length + ' 条状态已按后台改正', ch.length ? 'ok' : 'ok');
      if (typeof window.__refreshRetryBadge === 'function') window.__refreshRetryBadge();
      await refreshProject();
    } catch (e) {
      if (out) out.textContent = '校准失败：' + e.message;
      toast('校准失败：' + e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  };
})();
/* ================== AI 助手（内置 agent） ================== */
(function initAgent() {
  const rail = document.querySelector('.rail-btn[data-view="agent"]');
  const view = document.getElementById('view-agent');
  const msgs = document.getElementById('agentMessages');
  const input = document.getElementById('agentInput');
  const btnSend = document.getElementById('agentSend');
  const btnClear = document.getElementById('agentClear');
  const btnCopy = document.getElementById('agentCopyLog');
  const capsBox = document.getElementById('agentCaps');
  const traceBox = document.getElementById('agentTrace');
  const apprBox = document.getElementById('agentApprovals');
  const globalSwitch = document.getElementById('agentGlobalSwitch');
  const policyBox = document.getElementById('agentPolicy');
  if (!rail || !view || !msgs) return;

  let state = { caps: [], pendingApprovals: [], policy: null };

  function addMsg(role, text) {
    var div = document.createElement('div');
    div.className = 'agent-msg ' + role;
    var avatar = document.createElement('div');
    avatar.className = 'avatar';
    avatar.textContent = role === 'user' ? 'U' : 'A';
    var body = document.createElement('div');
    body.className = 'body';
    body.textContent = text;
    div.appendChild(avatar);
    div.appendChild(body);
    msgs.appendChild(div);
    msgs.scrollTop = msgs.scrollHeight;
    var empty = msgs.querySelector('.agent-msg-empty');
    if (empty) empty.remove();
  }

  async function loadCaps() {
    try {
      var r = await invoke('kernel:list', {});
      state.caps = r || [];
      var novel = state.caps.filter(function (c) { return c.group === '小说'; });
      capsBox.innerHTML = novel.map(function (c) {
        return '<div class="cap"><span class="cap-id">' + escapeHtml(c.id) + '</span>' +
          (c.danger === 'approve' ? '<span class="cap-cap-danger">[审批]</span>' : '') +
          '<div style="color:var(--muted);font-size:11px">' + escapeHtml(c.desc || '') + '</div></div>';
      }).join('') || '<div style="color:var(--muted);font-size:11px">暂无小说能力</div>';
    } catch (e) {
      capsBox.innerHTML = '<div style="padding:8px;color:#f47174">加载能力表失败：' + escapeHtml(e.message) + '</div>';
    }
  }

  async function refreshApprovals() {
    try {
      var r = await invoke('kernel:approvals', {});
      state.pendingApprovals = r || [];
      apprBox.innerHTML = state.pendingApprovals.map(function (a) {
        return '<div class="item"><div>' + escapeHtml(a.capId) + '</div>' +
          '<button class="btn ghost" onclick="window.__agentApprove(' + a.id + ', true)">批准</button>' +
          '<button class="btn ghost" onclick="window.__agentApprove(' + a.id + ', false)">拒绝</button></div>';
      }).join('') || '暂无审批';
    } catch (e) {
      apprBox.innerHTML = '<div style="color:var(--muted);font-size:11px">审批加载失败</div>';
    }
  }

  function renderPolicy(p) {
    if (!p) return;
    state.policy = p;
    if (globalSwitch) globalSwitch.checked = !!p.globalEnabled;
    if (!policyBox) return;
    var rows = (p.caps || []).map(function (c) {
      var off = c.enabled === false;
      var dangBtn = c.danger === 'approve'
        ? '<button class="agent-policy-danger approve" data-id="' + escapeHtml(c.id) + '" data-d="safe" title="点击切换为直接执行（不弹审批）">审批</button>'
        : '<button class="agent-policy-danger safe" data-id="' + escapeHtml(c.id) + '" data-d="approve" title="点击切换为需要用户审批">直接</button>';
      return '<div class="agent-policy-row' + (off ? ' off' : '') + '">' +
        '<span class="agent-policy-id">' + escapeHtml(c.id) + '</span>' +
        '<span class="agent-policy-title">' + escapeHtml(c.title || '') + '</span>' +
        dangBtn +
        '<label class="switch" title="启用/禁用此能力"><input type="checkbox" data-id="' + escapeHtml(c.id) + '"' + (off ? '' : ' checked') + '><span class="slider"></span></label>' +
        '</div>';
    }).join('');
    policyBox.innerHTML = rows || '<div style="color:var(--muted);font-size:11px">暂无能力</div>';
  }

  async function loadPolicy() {
    try {
      var r = await invoke('kernel:policy', {});
      renderPolicy(r);
    } catch (e) {
      if (policyBox) policyBox.innerHTML = '<div style="color:#f47174;padding:6px;font-size:11px">控制中心加载失败：' + escapeHtml(e.message) + '</div>';
    }
  }

  async function runAgent() {
    var q = input.value.trim();
    if (!q) return;
    addMsg('user', q);
    input.value = '';
    input.style.height = 'auto';

    addMsg('agent', '…');
    var lastMsg = msgs.lastElementChild;

    try {
      var r = await invoke('agent:run', { task: q });
      var text = (r && r.text) || '(无返回)';
      lastMsg.textContent = text;
    } catch (e) {
      lastMsg.textContent = '调用失败：' + escapeHtml(e.message);
      lastMsg.className = 'agent-msg agent';
    }
    msgs.scrollTop = msgs.scrollHeight;
    refreshApprovals();
  }

  rail.onclick = function () {
    switchView('agent');
    loadCaps();
    refreshApprovals();
    loadPolicy();
  };

  btnSend.onclick = runAgent;
  input.onkeydown = function (e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runAgent(); }
  };
  input.oninput = function () {
    input.style.height = 'auto';
    input.style.height = Math.min(120, input.scrollHeight) + 'px';
  };

  btnClear.onclick = function () {
    msgs.innerHTML = '';
    var empty = document.createElement('div');
    empty.className = 'agent-msg-empty';
    empty.textContent = '还没有对话，输入问题开始与 AI 助手交互';
    msgs.appendChild(empty);
  };

  btnCopy.onclick = async function () {
    var text = Array.from(msgs.querySelectorAll('.body')).map(function (b) { return b.textContent; }).join('\n\n');
    await navigator.clipboard.writeText(text);
    toast('日志已复制', 'ok');
  };

  var btnFloat = document.getElementById('agentFloat');
  if (btnFloat) btnFloat.onclick = function () { invoke('float:show', {}).then(function () { toast('AI 浮窗已打开（Ctrl/⌘+Shift+A 唤起）', 'ok'); }).catch(function (e) { toast('打开浮窗失败：' + e.message, 'err'); }); };

  window.__agentApprove = async function (id, approved) {
    try {
      await invoke('kernel:resolveApproval', { id: id, approved: approved });
      toast(approved ? '已批准' : '已拒绝', 'ok');
      refreshApprovals();
    } catch (e) {
      toast('审批失败：' + e.message, 'err');
    }
  };

  // —— 控制中心事件 ——
  if (globalSwitch) {
    globalSwitch.onchange = async function () {
      var want = globalSwitch.checked;
      try {
        await invoke('kernel:setAiEnabled', { enabled: want });
        toast(want ? '已开启全局 AI' : '已关闭全局 AI', 'ok');
        loadPolicy();
      } catch (e) {
        toast('切换失败：' + e.message, 'err');
        globalSwitch.checked = !want;
      }
    };
  }
  if (policyBox) {
    policyBox.onclick = async function (ev) {
      var t = ev.target;
      var id = t && t.getAttribute ? t.getAttribute('data-id') : null;
      if (!id) return;
      try {
        if (t.classList.contains('agent-policy-danger')) {
          var wantD = t.getAttribute('data-d');
          await invoke('kernel:setDanger', { id: id, danger: wantD });
          toast('已设为' + (wantD === 'approve' ? '审批' : '直接执行'), 'ok');
          loadPolicy();
        } else if (t.tagName === 'INPUT') {
          var want = t.checked;
          await invoke('kernel:setEnabled', { id: id, enabled: want });
          toast(want ? '已启用' : '已禁用', 'ok');
          loadPolicy();
        }
      } catch (e) {
        toast('设置失败：' + e.message, 'err');
        loadPolicy();
      }
    };
  }

  var origSwitchView = window.switchView;
  window.switchView = function (name) {
    if (origSwitchView) origSwitchView(name);
    if (name === 'agent') { loadCaps(); refreshApprovals(); loadPolicy(); }
  };

  setInterval(refreshApprovals, 5000);
})();


/* ================== 设置导入导出 ================== */
(function initSettingsIO() {
  const ex = document.getElementById('btnExportSettings');
  const im = document.getElementById('btnImportSettings');
  if (ex) ex.onclick = async function () {
    try {
      const r = await invoke('settings:export', {});
      if (r && r.saved) toast('已导出到 ' + r.file, 'ok');
    } catch (e) { toast('导出失败：' + e.message, 'err'); }
  };
  if (im) im.onclick = async function () {
    try {
      const r = await invoke('settings:import', {});
      if (r && r.imported) {
        state.settings = await invoke('settings:get');
        fillSettings();
        updateEngineBadge();
        toast('设置已导入', 'ok');
      }
    } catch (e) { toast('导入失败：' + e.message, 'err'); }
  };
})();

