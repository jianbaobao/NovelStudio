'use strict';
const path = require('path');
const { deepMerge, readJsonSafe, atomicWriteJson, ensureDir } = require('../util/core.js');

const DEFAULTS = {
  version: 1,
  engine: 'auto', // auto | offline | api
  ai: {
    provider: 'deepseek',
    baseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
    model: 'deepseek-chat',
    temperature: 1.15,
    maxTokens: 8000,
    timeoutMs: 180000,
    stream: true,
    // 多服务商：每个条目 = 一个可切换的 API 端点。
    // 留空时由 _migrateProviders() 依据顶层字段自动生成一条。
    providers: [],
    // —— AI 全局控制中心 ——
    globalEnabled: true, // 全局 AI 主开关：false 时所有内核能力拒绝执行
    // 能力级策略：{ [capId]: { enabled: bool, danger: 'safe'|'approve' } }
    caps: {},
  },
  writing: {
    chaptersPerRun: 3,
    targetWordsPerChapter: 2600,
    minWords: 1800,
    autoOutline: true,
    autoTitle: true,
    continuity: true,
    useTrainingRefs: true,
    refsCount: 4,
    batchMode: 'each',
  },
  typing: {
    baseDelayMs: 46,
    jitterMs: 34,
    punctuationPauseMs: 210,
    paragraphPauseMs: 620,
    mistakeRate: 0.012,
    burstEvery: 90,
    burstPauseMs: 900,
    firstFocusDelayMs: 700,
    afterTypeDelayMs: 1200,
    speed: 1.8,
  },
  publish: {
    platform: 'fanqie',
    cover: '',
    autoPublish: true,
    saveDraftFirst: false,
    chapterGapMs: 2600,
    retry: 2,
    // 出错就停：关掉后单章失败不影响后面的章节继续上传
    stopOnError: false,
    fillBookMeta: true,
    // 本轮失败章节自动补传一次（不重发已成功的）
    autoRetryFailed: true,
    // 单章看门狗：超过这个时间没有进展就强制跳过，避免整单卡死
    chapterTimeoutMs: 540000,
    // 看门狗：单章「多久完全没有任何进展」就判卡死（毫秒）；0 = 关闭
    stallTimeoutMs: 180000,
    // 启动后自动接着上传上次没传完的章节
    autoResume: true,
    // 一单传完还剩章就自动开下一单（把整本连续传完，不用一章点一次）
    autoContinue: true,
    // 发布设置里的「是否使用AI」：default 保持番茄预选 / yes / no
    aiDeclare: 'default',
  },
  sites: {
    fanqie: {
      enabled: true,
      name: '番茄小说',
      baseUrl: 'https://fanqienovel.com',
      loginPath: '/main/writer/',
      workbenchPath: '/main/writer/',
      // 番茄后台作品列表右上角是「创建新书」（文字链），旧版还有「新建作品」
      createEntry: ['创建新书', '新建作品', '创建作品', '创建小说', '开始创作', '开新书'],
      selectors: {
        bookName: '',
        synopsis: '',
        protagonist: '',
        tags: '',
        chapterTitle: '',
        content: '',
        saveBtn: '',
        publishBtn: '',
        newChapterBtn: '',
        newBook: '',
        createSubmit: '',
      },
    },
    qimao: {
      enabled: true,
      name: '七猫中文网',
      baseUrl: 'https://www.qimao.com',
      loginPath: '/author/',
      workbenchPath: '/author/',
      // 七猫作家中心作品列表右上角是橙色「新建小说」按钮
      createEntry: ['新建小说', '创建作品', '新建作品', '创建新书', '开始创作'],
      selectors: {
        bookName: '',
        synopsis: '',
        protagonist: '',
        tags: '',
        chapterTitle: '',
        content: '',
        saveBtn: '',
        publishBtn: '',
        newChapterBtn: '',
        newBook: '',
        createSubmit: '',
      },
    },
  },
  ui: {
    theme: 'ink',
    accent: '#7c5cff',
    density: 'comfortable',
    layoutMode: 'auto', // auto | split | stacked
    railCollapsed: false,
    lastProjectId: '',
    lastView: 'studio',
    onboarded: false,
    windowBounds: null,
    browserPaneWidth: 0, // 内置浏览器面板宽度（px），0 = 用默认比例（约工作区 55%，不小于 560）
    // 后台运行：点 × 只隐藏到托盘，任务继续跑（托盘菜单/Ctrl+Q 才真正退出）
    background: true,
    minimizeToTray: true,
  },
  db: {
    autoIndex: true,
    classifyThreshold: 0.22,
    chunkSize: 520,
    maxImportMB: 64,
  },
};

class Settings {
  constructor(dataDir) {
    this.dataDir = ensureDir(dataDir);
    this.file = path.join(this.dataDir, 'settings.json');
    const saved = readJsonSafe(this.file, {}) || {};
    this.data = deepMerge(JSON.parse(JSON.stringify(DEFAULTS)), saved);
    this._migrateProviders();
  }

  /** 兼容旧配置：没有 providers 时从顶层 baseUrl/apiKey/model 生成一条；并同步顶层字段 */
  _migrateProviders() {
    const ai = this.data.ai || (this.data.ai = {});
    if (!Array.isArray(ai.providers)) ai.providers = [];
    if (!ai.providers.length) {
      const id = ai.provider || 'deepseek';
      ai.providers = [{
        id: id,
        preset: id,
        name: ai.providerName || (id === 'deepseek' ? 'DeepSeek' : id),
        protocol: ai.protocol === 'anthropic' ? 'anthropic' : 'openai',
        baseUrl: ai.baseUrl || 'https://api.deepseek.com/v1',
        apiKey: ai.apiKey || '',
        model: ai.model || 'deepseek-chat',
      }];
      ai.provider = id;
    }
    let cur = ai.providers.find((p) => p.id === ai.provider);
    if (!cur) { cur = ai.providers[0]; ai.provider = cur.id; }
    // 顶层字段始终跟随当前服务商，方便手改配置与旧代码读取
    ai.baseUrl = cur.baseUrl;
    ai.apiKey = cur.apiKey;
    ai.model = cur.model;
    ai.protocol = cur.protocol || 'openai';
    return ai;
  }

  /** 切换 / 新增 / 删除服务商后调用，刷新顶层镜像字段 */
  syncProvider() {
    const ai = this._migrateProviders();
    this.save();
    return ai;
  }
  get(key, fallback) {
    if (key === undefined) return this.data;
    const parts = String(key).split('.');
    let cur = this.data;
    for (const p of parts) { if (cur == null) return fallback; cur = cur[p]; }
    return cur === undefined ? fallback : cur;
  }
  patch(patch) {
    this.data = deepMerge(this.data, patch || {});
    if (patch && patch.ai) {
      this._applyTopLevelToProvider(patch.ai);
      this._migrateProviders();
    }
    this.save();
    return this.data;
  }

  /**
   * 兼容「只改顶层 ai.apiKey / baseUrl / model」的老调用（手改配置、旧代码、测试）。
   * 若本次 patch 没显式带 providers，就把顶层字段同步到当前服务商。
   */
  _applyTopLevelToProvider(aiPatch) {
    const ai = this.data.ai;
    if (!ai || !Array.isArray(ai.providers) || !ai.providers.length) return;
    if (aiPatch.providers) return;
    const id = aiPatch.provider || ai.provider;
    const cur = ai.providers.find((p) => p.id === id) || ai.providers[0];
    if (!cur) return;
    if (typeof aiPatch.apiKey === 'string') cur.apiKey = aiPatch.apiKey;
    if (typeof aiPatch.baseUrl === 'string') cur.baseUrl = aiPatch.baseUrl;
    if (typeof aiPatch.model === 'string') cur.model = aiPatch.model;
    if (typeof aiPatch.protocol === 'string') cur.protocol = aiPatch.protocol;
  }
  reset() {
    this.data = JSON.parse(JSON.stringify(DEFAULTS));
    this.save();
    return this.data;
  }
  save() { atomicWriteJson(this.file, this.data); return this.data; }
}

module.exports = { Settings, DEFAULTS };
