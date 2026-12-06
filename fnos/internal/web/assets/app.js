/* 墨引 fnOS Web 前端：原生 JS，无构建步骤 */
(function () {
  var state = { projectId: '', project: null, chapterIndex: -1, tab: 'studio' };
  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };
  // 统一网关会带上 /app/Moyin 前缀，这里按当前路径自动推导 API 根
  var BASE = (function () {
    var p = location.pathname;
    var i = p.indexOf('/app/');
    if (i === 0) {
      var seg = p.split('/').slice(0, 3).join('/');
      return seg;
    }
    return '';
  })();
  function api(path, opt) {
    return fetch(BASE + path, opt).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok || j.ok === false) throw new Error(j.error || ('HTTP ' + r.status));
        return j;
      });
    });
  }
  function toast(msg, isErr) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast show' + (isErr ? ' err' : '');
    clearTimeout(t._h);
    t._h = setTimeout(function () { t.className = 'toast'; }, 3600);
  }
  function appendLog(line) {
    var box = $('#log');
    var atBottom = box.scrollTop + box.clientHeight >= box.scrollHeight - 24;
    var d = document.createElement('div');
    d.textContent = line;
    box.appendChild(d);
    while (box.children.length > 800) box.removeChild(box.firstChild);
    if (atBottom) box.scrollTop = box.scrollHeight;
  }

  /* ---------- 标签切换 ---------- */
  $$('nav button').forEach(function (b) {
    b.onclick = function () {
      $$('nav button').forEach(function (x) { x.classList.remove('on'); });
      b.classList.add('on');
      state.tab = b.dataset.tab;
      ['studio', 'chapters', 'materials', 'settings'].forEach(function (t) {
        $('#tab-' + t).hidden = (t !== state.tab);
      });
      if (state.tab === 'chapters') renderChapters();
      if (state.tab === 'settings') loadSettings();
    };
  });

  /* ---------- 状态刷新 ---------- */
  function refresh() {
    return api('/api/state').then(function (s) {
      $('#ver').textContent = 'v' + s.version;
      $('#prov').textContent = s.provider;
      $('#busy').textContent = s.busy ? ('运行中：' + s.busyWhat) : '';
      $('#platform').value = s.platform;
      $('#chapters').value = s.chaptersPerRun;
      $('#words').value = s.targetWords;
      $('#speed').value = s.typingSpeed;
      $('#matCount').textContent = '已索引片段：' + s.materials;
      $('#sEnv').textContent = '数据目录：' + s.dataDir + ' ｜ 平台：番茄小说 / 七猫中文网（无沙盒）';
      renderProjects(s.projects);
      if (!state.projectId && s.projects.length) selectProject(s.projects[0].id);
      return s;
    }).catch(function (e) { toast('刷新失败：' + e.message, true); });
  }

  function renderProjects(list) {
    var box = $('#projectList');
    if (!list.length) { box.innerHTML = '<div class="mut">还没有作品，点「新建作品」开始</div>'; return; }
    box.innerHTML = '';
    list.forEach(function (p) {
      var d = document.createElement('div');
      d.className = 'pitem' + (p.id === state.projectId ? ' on' : '');
      var chips = '';
      if (p.published) chips += '<span class="chip ok">已发 ' + p.published + '</span> ';
      if (p.pending) chips += '<span class="chip wait">待发 ' + p.pending + '</span> ';
      if (p.failed) chips += '<span class="chip fail">失败 ' + p.failed + '</span> ';
      d.innerHTML = '<div style="flex:1"><div class="nm">' + esc(p.name) + '</div>' +
        '<div class="meta">' + esc(p.title || '（未生成设定）') + ' ｜ ' + (p.chapters || 0) + ' 章 ｜ ' + (p.outline || 0) + ' 章大纲</div></div>' + chips;
      d.onclick = function () { selectProject(p.id); };
      box.appendChild(d);
    });
  }

  function selectProject(id) {
    state.projectId = id;
    return api('/api/project?id=' + encodeURIComponent(id)).then(function (r) {
      state.project = r.project;
      $('#direction').value = r.project.direction || '';
      $$('.pitem').forEach(function (x, i) { x.classList.toggle('on', i === -1); });
      refresh();
      if (state.tab === 'chapters') renderChapters();
    }).catch(function (e) { toast('打开作品失败：' + e.message, true); });
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------- 章节 ---------- */
  function renderChapters() {
    var box = $('#chapterList');
    if (!state.project) { box.innerHTML = '<div class="mut" style="padding:10px">请先选择作品</div>'; return; }
    var chs = state.project.chapters || [];
    if (!chs.length) { box.innerHTML = '<div class="mut" style="padding:10px">还没有章节</div>'; return; }
    box.innerHTML = '';
    chs.forEach(function (c) {
      var d = document.createElement('div');
      d.className = 'crow' + (c.index === state.chapterIndex ? ' on' : '');
      var cls = c.status === 'published' ? 'ok' : (c.status === 'failed' ? 'fail' : 'wait');
      var label = c.status === 'published' ? '已发布' : (c.status === 'failed' ? '失败' : '已写');
      d.innerHTML = '<span class="idx">第' + c.index + '章</span><span class="ti">' + esc(c.title || '未命名') +
        '</span><span class="chip ' + cls + '">' + label + '</span><span class="mut">' + (c.words || 0) + ' 字</span>';
      d.onclick = function () { state.chapterIndex = c.index; $('#chTitle').value = c.title || ''; $('#chBody').value = c.content || ''; $('#chWords').textContent = (c.words || 0) + ' 字'; renderChapters(); };
      box.appendChild(d);
    });
    if (state.chapterIndex < 0 && chs.length) {
      state.chapterIndex = chs[0].index;
      $('#chTitle').value = chs[0].title || '';
      $('#chBody').value = chs[0].content || '';
      $('#chWords').textContent = (chs[0].words || 0) + ' 字';
    }
  }

  /* ---------- 事件绑定 ---------- */
  $('#btnRefresh').onclick = function () { refresh(); toast('已刷新'); };
  $('#btnNewProject').onclick = function () {
    var name = prompt('作品名称');
    if (!name) return;
    var dir = prompt('方向与思路（可留空）') || '';
    api('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: name, direction: dir }) })
      .then(function (r) { toast('已创建'); return selectProject(r.project.id); })
      .catch(function (e) { toast('创建失败：' + e.message, true); });
  };
  function saveQuick() {
    var body = {
      platform: $('#platform').value,
      chaptersPerRun: Number($('#chapters').value) || 3,
      targetWords: Number($('#words').value) || 2600,
      typingSpeed: Number($('#speed').value) || 1.8
    };
    return api('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  }
  $('#btnPlan').onclick = function () {
    if (!state.projectId) return toast('请先选择作品', true);
    saveQuick().then(function () {
      return api('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({}) });
    }).catch(function () {}).then(function () {
      return api('/api/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: state.projectId }) });
    }).then(function () { toast('已开始生成设定'); refresh(); })
      .catch(function (e) { toast(e.message, true); });
  };
  $('#btnWrite').onclick = function () {
    if (!state.projectId) return toast('请先选择作品', true);
    saveQuick().then(function () {
      return api('/api/write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: state.projectId, count: Number($('#chapters').value) || 3 }) });
    }).then(function () { toast('已开始写作'); refresh(); })
      .catch(function (e) { toast(e.message, true); });
  };
  $('#btnPublish').onclick = function () {
    if (!state.projectId) return toast('请先选择作品', true);
    if (!confirm('确认上传到真实平台？（会真实发布章节）')) return;
    saveQuick().then(function () {
      return api('/api/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: state.projectId, maxChapters: Number($('#chapters').value) || 3 }) });
    }).then(function () { toast('已开始上传'); refresh(); })
      .catch(function (e) { toast(e.message, true); });
  };
  $('#btnRetry').onclick = function () {
    if (!state.projectId) return toast('请先选择作品', true);
    api('/api/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: state.projectId, onlyFailed: true }) })
      .then(function () { toast('开始重传失败章节'); refresh(); })
      .catch(function (e) { toast(e.message, true); });
  };
  $('#btnStop').onclick = function () {
    api('/api/cancel', { method: 'POST' }).then(function () { toast('已请求停止'); }).catch(function (e) { toast(e.message, true); });
  };
  $('#btnSaveChapter').onclick = function () {
    if (!state.projectId || state.chapterIndex < 0) return toast('请先选择章节', true);
    api('/api/chapter', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: state.projectId, index: state.chapterIndex, title: $('#chTitle').value, content: $('#chBody').value }) })
      .then(function (r) { toast('已保存，' + r.words + ' 字'); return selectProject(state.projectId); })
      .catch(function (e) { toast(e.message, true); });
  };
  $('#btnCheck').onclick = function () {
    var t = $('#chBody').value;
    var issues = [];
    if (/[！!]{2,}/.test(t)) issues.push('连续感叹号');
    if (/[…]{2,}/.test(t)) issues.push('省略号拖节奏');
    if (/(?:[^。！？\n]{1,4}[。！？]){4,}/.test(t)) issues.push('碎句流');
    ['绝了', '破防', 'yyds'].forEach(function (w) { if (t.indexOf(w) >= 0) issues.push('口水词：' + w); });
    toast(issues.length ? ('发现：' + issues.join('、')) : '没有发现明显问题', issues.length > 0);
  };
  $('#btnPubChapter').onclick = function () {
    if (!state.projectId || state.chapterIndex < 0) return toast('请先选择章节', true);
    api('/api/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ projectId: state.projectId, onlyIndex: state.chapterIndex }) })
      .then(function () { toast('开始上传该章'); refresh(); })
      .catch(function (e) { toast(e.message, true); });
  };
  $('#btnImport').onclick = function () {
    var text = $('#matText').value;
    if (!text.trim()) return toast('请先粘贴素材', true);
    api('/api/materials', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: $('#matName').value, text: text }) })
      .then(function (r) { toast('已导入，' + r.chunks + ' 个片段'); $('#matText').value = ''; refresh(); })
      .catch(function (e) { toast(e.message, true); });
  };
  $('#btnSearch').onclick = function () {
    var q = $('#matQuery').value;
    api('/api/materials?q=' + encodeURIComponent(q)).then(function (r) {
      var box = $('#matResults');
      if (!r.results || !r.results.length) { box.textContent = '没有匹配的片段'; return; }
      box.textContent = r.results.map(function (x, i) { return '【' + (i + 1) + '】' + x; }).join('\n\n');
    }).catch(function (e) { toast(e.message, true); });
  };

  /* ---------- 设置 ---------- */
  function loadSettings() {
    api('/api/settings').then(function (r) {
      var p = (r.providerMasked && r.providerMasked[0]) || {};
      $('#sName').value = p.name || '';
      $('#sBase').value = p.baseUrl || '';
      $('#sModel').value = p.model || '';
      $('#sKey').value = '';
      $('#sKey').placeholder = p.apiKey ? ('当前：' + p.apiKey) : '未配置';
      $('#sProto').value = p.protocol || 'openai';
      $('#sTemp').value = p.temperature || 1.1;
      var s = r.settings;
      $('#sAutoRetry').value = s.publish.AutoRetryFailed ? '1' : '0';
      $('#sStop').value = s.publish.StopOnError ? '1' : '0';
      $('#sBudget').value = s.publish.RetryBudgetMin;
      $('#sChTimeout').value = s.publish.ChapterTimeoutMin;
      $('#sNight').value = s.publish.ForceNight ? '1' : '0';
    }).catch(function (e) { toast('读取设置失败：' + e.message, true); });
  }
  $('#btnTestAI').onclick = function () {
    api('/api/settings/test', { method: 'POST' }).then(function () { toast('正在测试，请看日志'); }).catch(function (e) { toast(e.message, true); });
  };
  $('#btnSaveSettings').onclick = function () {
    var body = {
      provider: {
        name: $('#sName').value, baseUrl: $('#sBase').value, model: $('#sModel').value,
        apiKey: $('#sKey').value, protocol: $('#sProto').value, temperature: Number($('#sTemp').value) || 0
      },
      autoRetry: $('#sAutoRetry').value === '1',
      stopOnError: $('#sStop').value === '1',
      retryBudgetMin: Number($('#sBudget').value) || 5,
      chapterTimeoutMin: Number($('#sChTimeout').value) || 9,
      forceNight: $('#sNight').value === '1'
    };
    api('/api/settings', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then(function () { toast('设置已保存'); refresh(); })
      .catch(function (e) { toast(e.message, true); });
  };

  /* ---------- 日志流 ---------- */
  function connectLogs() {
    var es = new EventSource(BASE + '/api/logs');
    es.onmessage = function (ev) { if (ev.data) appendLog(ev.data); };
    es.onerror = function () { es.close(); setTimeout(connectLogs, 4000); };
  }

  refresh();
  connectLogs();
  setInterval(function () { if (state.tab === 'studio' || state.tab === 'chapters') refresh(); }, 5000);
})();
