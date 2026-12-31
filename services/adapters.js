'use strict';

/**
 * 服务适配器：把 HTTP 客户端包装成与原类同形的对象（AI / TrainingDB / KnowledgeIndex），
 * 让 Writer、kernel 插件等上层代码无需感知「远程服务」还是「进程内实例」。
 * 注意：所有方法都返回 Promise（远程调用天然异步）；上层如需同步读取的属性
 *（如 ai.mode / ai.lastUsage / training.index）由适配器在本地维护镜像。
 */
function stripCallbacks(opts) {
  if (!opts || typeof opts !== 'object') return opts || {};
  const o = {};
  for (const k in opts) {
    if (['onToken', 'onEvent', 'onDelta', 'onProgress', 'signal', 'onStream'].indexOf(k) >= 0) continue;
    const v = opts[k];
    if (typeof v === 'function') continue;
    o[k] = v;
  }
  return o;
}

/** AI（app/ai/llm.js）远程适配器；settings 传入主应用的 Settings，供 kernel 插件读应用配置 */
function createAiAdapter(client, settings) {
  const a = {
    client: client,
    settings: settings || null,
    get: function (key, fallback) { try { return a.settings ? a.settings.get(key, fallback) : fallback; } catch (e) { return fallback; } },
    mode: 'api',
    apiReady: false,
    lastUsage: null,
    chat: async function (opts) {
      const d = await client.post('/chat', stripCallbacks(opts));
      if (d && d.usage) a.lastUsage = d.usage;
      return d;
    },
    chatTools: async function (messages, tools, opts) {
      return client.post('/chatTools', { messages: messages || [], tools: tools || [], opts: stripCallbacks(opts) });
    },
    listModels: function (override) {
      return client.get('/models', override ? { provider: override } : undefined);
    },
    current: async function () { try { return await client.get('/provider'); } catch (e) { return null; } }, // 远程服务经 /provider 返回脱敏明细
    test: function (provider) { return client.post('/test', provider ? { provider: provider } : {}); },
    plan: async function (p) {
      const d = await client.post('/plan', stripCallbacks(p));
      if (d && d.usage) a.lastUsage = d.usage;
      return d;
    },
    chapter: async function (p) {
      const d = await client.post('/chapter', stripCallbacks(p));
      if (d && d.usage) a.lastUsage = d.usage;
      return d;
    },
    analyzeMaterial: function (p) { return client.post('/analyzeMaterial', p); },
    cleanChapter: function (text) { return client.post('/cleanChapter', { text: text }); },
    refreshHealth: async function () {
      try {
        const h = await client.get('/health');
        if (h) { a.mode = h.mode || a.mode; a.apiReady = !!(h.apiReady); }
        return !!h;
      } catch (e) { return false; }
    },
  };
  return a;
}

/** TrainingDB（训练知识库）远程适配器 */
function createTrainingAdapter(client) {
  return {
    client: client,
    index: {}, // 真值：索引由服务端按需维护，writer 的 ensureReady 分支无需触发
    list: function () { return client.get('/training/list'); },
    get: function (id) { return client.get('/training/' + encodeURIComponent(id)); },
    chunks: function (id) { return client.get('/training/' + encodeURIComponent(id) + '/chunks'); },
    importText: function (opts) { return client.post('/training/import', opts); },
    importFiles: function (list) { return client.post('/training/importFiles', { list: list }); },
    remove: function (id) { return client.post('/training/remove', { id: id }); },
    buildIndexAsync: function () { return client.post('/training/build', {}); },
    buildIndex: function () { return client.post('/training/build', {}); },
    ensureReady: function () { return client.post('/training/build', {}); },
    ensureIndex: function () { return client.post('/training/build', {}); },
    search: function (query, o) {
      return client.get('/training/search', { q: query, k: o && o.k, category: o && o.category });
    },
    references: function (o) {
      return client.get('/training/references', { genre: o && o.genre, count: o && o.count, extraQuery: o && o.extraQuery });
    },
    ensureIndexManifest: function () { return client.get('/training/manifest'); },
  };
}

/** KnowledgeIndex（知识库）远程适配器 */
function createKnowledgeAdapter(client) {
  return {
    client: client,
    listRoots: function () { return client.get('/knowledge/listRoots'); },
    addRoot: function (dir, name) { return client.post('/knowledge/addRoot', { dir: dir, name: name }); },
    removeRoot: function (id) { return client.post('/knowledge/removeRoot', { id: id }); },
    scan: function (opts) { return client.post('/knowledge/scan', opts || {}); },
    search: function (query, o) {
      return client.get('/knowledge/search', { q: query, k: o && o.k, category: o && o.category });
    },
    snippets: function (fileId, query, maxChars) {
      return client.get('/knowledge/snippets', { fileId: fileId, query: query, maxChars: maxChars });
    },
    references: function (o) {
      return client.get('/knowledge/references', { genre: o && o.genre, query: o && o.query, count: o && o.count });
    },
    stats: function () { return client.get('/knowledge/stats'); },
    list: function (o) { return client.get('/knowledge/list', o || {}); },
    load: function () {},
  };
}

module.exports = { createAiAdapter: createAiAdapter, createTrainingAdapter: createTrainingAdapter, createKnowledgeAdapter: createKnowledgeAdapter, stripCallbacks: stripCallbacks };