'use strict';

/* ==================== AI 诊断 ==================== */
(function initDiag() {
  var mask = document.getElementById('diagMask');
  var result = document.getElementById('diagResult');
  var resultTitle = document.getElementById('diagResultTitle');
  var resultText = document.getElementById('diagResultText');
  var runBtn = document.getElementById('diagRun');
  if (!mask || !runBtn) return;

  function show() { mask.hidden = false; }
  function hide() { mask.hidden = true; }
  function setResult(title, text) {
    resultTitle.textContent = title;
    resultText.textContent = text || '';
    result.hidden = false;
  }

  var btn = document.getElementById('agentDiag');
  if (btn) btn.onclick = show;
  document.getElementById('diagClose').onclick = hide;
  mask.addEventListener('click', function (e) { if (e.target === mask) hide(); });
  // 托盘 / 其它入口唤起诊断弹窗
  if (window.api && window.api.on) { try { window.api.on('diag:open', show); } catch (e) {} }

  document.getElementById('diagTutorial').onclick = function () {
    invoke('app:openExternal', { url: 'https://github.com/jianbaobao/NovelStudio/blob/main/README.md' }).catch(function (e) { toast('打开失败：' + e.message, 'err'); });
  };
  document.getElementById('diagBackup').onclick = function () {
    invoke('app:openDataDir', {}).then(function () { toast('已打开数据目录', 'ok'); }).catch(function (e) { toast('打开失败：' + e.message, 'err'); });
  };

  var settingsBtn = document.getElementById('diagSettings');
  if (settingsBtn) settingsBtn.onclick = function () { hide(); if (typeof switchView === 'function') switchView('settings'); };

  document.getElementById('diagBackupBtn').onclick = async function () {
    try {
      var b = await invoke('data:backup', {});
      if (b && b.canceled) return;
      toast('备份完成：' + (b && b.file) + '（' + (b && b.size ? Math.round(b.size / 1048576) : 0) + ' MB）', 'ok');
    } catch (e) { toast('备份失败：' + e.message, 'err'); }
  };
  document.getElementById('diagRestoreBtn').onclick = async function () {
    if (!confirm('恢复备份会覆盖当前数据，并自动重启应用。确定继续？')) return;
    try {
      var r = await invoke('data:restore', {});
      if (r && r.canceled) return;
      toast('已恢复，应用即将重启…', 'ok');
    } catch (e) { toast('恢复失败：' + e.message, 'err'); }
  };

  document.getElementById('diagEnv').onclick = async function () {
    try {
      var res = await invoke('diag:run', {});
      var items = (res && res.items) || [];
      var lines = items.map(function (it) { return (it.ok ? '[OK] ' : '[!] ') + it.name + '：' + it.detail; });
      var bad = items.filter(function (it) { return !it.ok; });
      setResult('环境自检（' + (items.length - bad.length) + '/' + items.length + ' 通过）', lines.join('\n'));
    } catch (e) { setResult('环境自检', '失败：' + e.message); }
  };

  runBtn.onclick = async function () {
    if (runBtn.disabled) return;
    runBtn.disabled = true;
    try {
      setResult('AI 诊断', '正在收集环境信息并请 AI 分析…（可能需要十几秒）');
      var r = await invoke('diag:ai', {});
      setResult('AI 诊断结果', (r && r.text) || '(AI 未返回内容)');
    } catch (e) {
      setResult('AI 诊断', '诊断失败：' + e.message);
    } finally {
      runBtn.disabled = false;
    }
  };

  document.getElementById('diagCopy').onclick = function () {
    navigator.clipboard.writeText(resultText.textContent || '').then(function () { toast('已复制', 'ok'); }).catch(function () {});
  };
})();