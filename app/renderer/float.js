'use strict';

// ===== 轻量 invoke（解包主进程 handle 的 {ok,data}）=====
async function invoke(channel, payload) {
  const res = await window.api.invoke(channel, payload);
  if (!res || res.ok === false) throw new Error((res && res.error) || '调用失败');
  return res.data;
}
function $(sel) { return document.querySelector(sel); }
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]; }); }

const msgs = $('#floatMessages');
const input = $('#floatInput');
const sendBtn = $('#floatSend');
const panel = $('#floatPanel');
const paneCaps = $('#pane-caps');
const paneCtrl = $('#pane-ctrl');
const paneAppr = $('#pane-appr');
const apprBadge = $('#apprBadge');
const globalSwitch = $('#floatGlobalSwitch');
const policyBox = $('#floatPolicy');
const stateEl = $('#floatState');

let state = { caps: [], approvals: [], policy: null, busy: false };

function addMsg(role, text) {
  const div = document.createElement('div');
  div.className = 'float-msg ' + role;
  const av = document.createElement('div');
  av.className = 'av';
  av.textContent = role === 'user' ? 'U' : 'A';
  const bd = document.createElement('div');
  bd.className = 'bd';
  bd.textContent = text;
  div.appendChild(av); div.appendChild(bd);
  msgs.appendChild(div);
  msgs.scrollTop = msgs.scrollHeight;
  const empty = msgs.querySelector('.float-msg-empty');
  if (empty) empty.remove();
  return bd;
}

function setState(txt) { if (stateEl) stateEl.textContent = txt ? ('· ' + txt) : ''; }

async function loadCaps() {
  try {
    state.caps = (await invoke('kernel:list', {})) || [];
    const novel = state.caps.filter(function (c) { return c.group === '小说'; });
    paneCaps.innerHTML = (novel.length ? novel : state.caps).map(function (c) {
      return '<div class="cap"><span class="cap-id">' + esc(c.id) + '</span>' +
        (c.danger === 'approve' ? '<span class="cap-danger">[审批]</span>' : '') +
        '<div class="cap-desc">' + esc(c.desc || '') + '</div></div>';
    }).join('') || '<div class="f-muted">暂无能力</div>';
  } catch (e) { paneCaps.innerHTML = '<div class="f-muted">加载失败：' + esc(e.message) + '</div>'; }
}

async function refreshApprovals() {
  try {
    state.approvals = (await invoke('kernel:approvals', {})) || [];
    const pending = state.approvals;
    if (apprBadge) { apprBadge.textContent = pending.length; apprBadge.hidden = pending.length === 0; }
    paneAppr.innerHTML = pending.map(function (a) {
      return '<div class="appr-item"><span class="aid">' + esc(a.capId) + '</span>' +
        '<span><button class="abtn ok" data-id="' + esc(a.id) + '" data-ok="1">批准</button>' +
        '<button class="abtn no" data-id="' + esc(a.id) + '" data-ok="0">拒绝</button></span></div>';
    }).join('') || '<div class="f-muted">暂无审批</div>';
  } catch (e) { paneAppr.innerHTML = '<div class="f-muted">加载失败</div>'; }
}

function renderPolicy(p) {
  if (!p) return;
  state.policy = p;
  if (globalSwitch) globalSwitch.checked = !!p.globalEnabled;
  const rows = (p.caps || []).map(function (c) {
    const off = c.enabled === false;
    const dbtn = c.danger === 'approve'
      ? '<button class="ctrl-danger approve" data-id="' + esc(c.id) + '" data-d="safe">审批</button>'
      : '<button class="ctrl-danger safe" data-id="' + esc(c.id) + '" data-d="approve">直接</button>';
    return '<div class="ctrl-row' + (off ? ' off' : '') + '">' +
      '<span class="pid">' + esc(c.id) + '</span>' +
      '<span class="ptitle">' + esc(c.title || '') + '</span>' + dbtn +
      '<label class="fswitch"><input type="checkbox" data-id="' + esc(c.id) + '"' + (off ? '' : ' checked') + '><span class="fslider"></span></label>' +
      '</div>';
  }).join('');
  policyBox.innerHTML = rows || '<div class="f-muted">暂无能力</div>';
}

async function loadPolicy() {
  try { renderPolicy(await invoke('kernel:policy', {})); }
  catch (e) { policyBox.innerHTML = '<div class="f-muted">加载失败</div>'; }
}

async function loadCost() {
  const line = $('#floatCostLine'), box = $('#floatBudget');
  try {
    const c = await invoke('ai:cost', {});
    if (line) {
      const cost = (c.estimatedCost != null && isFinite(c.estimatedCost)) ? c.estimatedCost : 0;
      let txt = c.enabled ? (c.used + ' / ' + c.budget + ' tokens') : (c.used + ' tokens');
      txt += '（' + c.calls + ' 次）· 约 ¥' + cost;
      if (c.over) txt += ' · 已超限！';
      if (c.byProvider && c.byProvider.length) {
        txt += '\n' + c.byProvider.slice(0, 3).map(function (p) { return p.provider + ' ' + p.tokens + ' tok ¥' + p.cost; }).join(' · ');
      }
      line.textContent = txt;
    }
    if (box && !box.dataset.editing) box.value = c.budget || '';
  } catch (e) { if (line) line.textContent = '不可用'; }
}

async function saveBudget() {
  const box = $('#floatBudget');
  if (!box) return;
  box.dataset.editing = '1';
  try {
    const b = Math.max(0, Math.floor(Number(box.value) || 0));
    await invoke('ai:setBudget', { budget: b });
    await loadCost();
  } catch (e) { alert('保存预算失败：' + e.message); }
  delete box.dataset.editing;
}

async function runAgent() {
  const q = input.value.trim();
  if (!q || state.busy) return;
  state.busy = true;
  sendBtn.disabled = true;
  setState('思考中…');
  addMsg('user', q);
  input.value = ''; input.style.height = 'auto';
  const bd = addMsg('agent', '…');
  try {
    const r = await invoke('agent:run', { task: q });
    bd.textContent = (r && r.text) || '(无返回)';
    setState('就绪');
  } catch (e) {
    bd.textContent = '调用失败：' + esc(e.message);
    setState('错误');
  } finally {
    state.busy = false;
    sendBtn.disabled = false;
    msgs.scrollTop = msgs.scrollHeight;
    refreshApprovals();
  }
}

// ===== 事件 ===== 
sendBtn.onclick = runAgent;
input.onkeydown = function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runAgent(); } };
input.oninput = function () { input.style.height = 'auto'; input.style.height = Math.min(110, input.scrollHeight) + 'px'; };

$('#floatClear').onclick = function () {
  msgs.innerHTML = '';
  const empty = document.createElement('div');
  empty.className = 'float-msg-empty';
  empty.innerHTML = '全局 AI 助手 · 输入问题开始交互<br><span class="hint">Ctrl/⌘+Shift+A 随时唤起或收起</span>';
  msgs.appendChild(empty);
};
$('#floatHide').onclick = function () { invoke('float:hide', {}).catch(function () {}); };
$('#floatClose').onclick = function () { invoke('float:hide', {}).catch(function () {}); };

$('#floatTogglePanel').onclick = function () {
  panel.hidden = !panel.hidden;
  if (!panel.hidden) { loadCaps(); refreshApprovals(); loadPolicy(); }
};

// 标签切换
document.querySelectorAll('.ftab').forEach(function (tab) {
  tab.onclick = function () {
    document.querySelectorAll('.ftab').forEach(function (t) { t.classList.remove('active'); });
    tab.classList.add('active');
    const name = tab.getAttribute('data-tab');
    paneCaps.hidden = name !== 'caps';
    paneCtrl.hidden = name !== 'ctrl';
    paneAppr.hidden = name !== 'appr';
    if (name === 'ctrl') loadCost();
    if (name === 'caps') loadCaps();
    else if (name === 'ctrl') loadPolicy();
    else if (name === 'appr') refreshApprovals();
  };
});

// 审批按钮（事件委托）
paneAppr.addEventListener('click', async function (ev) {
  const b = ev.target;
  const id = b && b.getAttribute && b.getAttribute('data-id');
  if (!id) return;
  const ok = b.getAttribute('data-ok') === '1';
  try {
    await invoke('kernel:resolveApproval', { id: id, approved: ok });
    refreshApprovals();
  } catch (e) {}
});

// 控制中心：全局开关 + 策略行
if (globalSwitch) {
  globalSwitch.onchange = async function () {
    const want = globalSwitch.checked;
    try { await invoke('kernel:setAiEnabled', { enabled: want }); loadPolicy(); }
    catch (e) { globalSwitch.checked = !want; }
  };
}
policyBox.addEventListener('click', async function (ev) {
  const t = ev.target;
  const id = t && t.getAttribute ? t.getAttribute('data-id') : null;
  if (!id) return;
  try {
    if (t.classList.contains('ctrl-danger')) {
      await invoke('kernel:setDanger', { id: id, danger: t.getAttribute('data-d') });
    } else if (t.tagName === 'INPUT') {
      await invoke('kernel:setEnabled', { id: id, enabled: t.checked });
    }
    loadPolicy();
  } catch (e) { loadPolicy(); }
});

// 初始加载
loadCaps();
refreshApprovals();
setInterval(refreshApprovals, 5000);

// 唤起时刷新
var budgetSave = $('#floatBudgetSave');
if (budgetSave) budgetSave.onclick = saveBudget;
var budgetInput = $('#floatBudget');
if (budgetInput) budgetInput.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); saveBudget(); } });

// —— 紧凑模式：切换 body.compact + 通知主进程调整窗口高度 ——
var compactBtn = $('#floatCompact');
if (compactBtn) compactBtn.onclick = function () {
  var compact = document.body.classList.toggle('compact');
  invoke('float:setCompact', { compact: compact }).catch(function () {});
};

// —— 浮窗内 AI 诊断：收集环境 + AI 分析，结果写入对话区 ——
var diagBtn = $('#floatDiag');
if (diagBtn) diagBtn.onclick = async function () {
  if (state.busy) return;
  state.busy = true;
  setState('诊断中…');
  addMsg('user', 'AI 诊断');
  var bd = addMsg('agent', '正在收集环境信息并请 AI 分析…（可能需要十几秒）');
  try {
    var r = await invoke('diag:ai', {});
    bd.textContent = (r && r.text) || '(AI 未返回内容)';
    setState('就绪');
  } catch (e) {
    bd.textContent = '诊断失败：' + e.message;
    setState('错误');
  } finally {
    state.busy = false;
    msgs.scrollTop = msgs.scrollHeight;
  }
};
window.addEventListener('focus', function () { loadCaps(); refreshApprovals(); loadPolicy(); loadCost(); });