'use strict';
const { EventEmitter } = require('events');
const path = require('path');
const { newId, sleep, countWords } = require('../util/core.js');
const { ResumeStore } = require('./resume.js');

class JobRunner extends EventEmitter {
  constructor(deps) {
    super();
    this.deps = deps;
    this.jobs = new Map();
    this.queue = [];
    this.running = false;
    this.current = null;
    // 断点续传文件：<数据目录>/resume.json
    const dataDir = (deps && (deps.dir || deps.dataDir)) || process.cwd();
    this.resume = new ResumeStore(path.join(dataDir, 'resume.json'));
  }

  /** 读取上次没传完的章节（没有则 null） */
  pendingResume() { return this.resume ? this.resume.get() : null; }
  /** 清掉续传记录 */
  clearResume() { return this.resume ? this.resume.clear() : false; }

  create(spec) {
    const job = {
      id: newId('job'),
      type: spec.type || 'autopilot',
      projectId: spec.projectId,
      status: 'queued',
      createdAt: Date.now(),
      startedAt: 0,
      finishedAt: 0,
      percent: 0,
      stage: '排队中',
      detail: '',
      logs: [],
      spec: spec,
      result: null,
      error: null,
    };
    this.jobs.set(job.id, job);
    this.queue.push(job.id);
    this.emit('update', this.serialize(job));
    this.pump();
    return job;
  }

  serialize(job) {
    return {
      id: job.id, type: job.type, projectId: job.projectId, status: job.status,
      percent: job.percent, stage: job.stage, detail: job.detail,
      startedAt: job.startedAt, finishedAt: job.finishedAt,
      logs: job.logs.slice(-120), error: job.error, result: job.result, usage: job.usage || null,
    };
  }

  list() { return Array.from(this.jobs.values()).map(j => this.serialize(j)); }
  get(id) { return this.jobs.get(id); }

  cancel(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.cancelRequested = true;
    // 立刻打断正在进行的网络流 / 打字循环，而不是等这一章跑完
    if (job._abort) { try { job._abort.abort(); } catch (e) {} }
    if (this.current === job.id) {
      job.stage = '正在停止…';
      this.emit('update', this.serialize(job));
    }
    return true;
  }

  /** 强制结束：等不到正常退出时用，直接把任务判为取消并释放队列 */
  forceCancel(id) {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.cancelRequested = true;
    if (job._abort) { try { job._abort.abort(); } catch (e) {} }
    job.status = 'cancelled';
    job.stage = '已取消（强制结束）';
    job.finishedAt = Date.now();
    this.emit('update', this.serialize(job));
    if (this.current === job.id) {
      this.running = false;
      this.current = null;
      setTimeout(() => this.pump(), 50);
    }
    return true;
  }

  log(job, text, level) {
    job.logs.push({ t: Date.now(), text: text, level: level || 'info' });
    if (job.logs.length > 800) job.logs.shift();
    this.emit('update', this.serialize(job));
  }

  update(job, patch) {
    Object.assign(job, patch);
    this.emit('update', this.serialize(job));
  }

  async pump() {
    if (this.running) return;
    const nextId = this.queue.shift();
    if (!nextId) return;
    const job = this.jobs.get(nextId);
    if (!job) return this.pump();
    this.running = true;
    this.current = job.id;
    job._abort = new AbortController();
    job.status = 'running';
    job.startedAt = Date.now();
    this.emit('update', this.serialize(job));
    try {
      const result = await this.execute(job);
      job.status = job.cancelRequested ? 'cancelled' : 'done';
      job.result = result;
      job.percent = 100;
      job.stage = job.cancelRequested ? '已取消' : '已完成';
    } catch (e) {
      // 用户点停止导致的异常，不应显示成「失败」
      if (job.cancelRequested || e.message === '任务已取消' || e.message === '已取消' || (e.name === 'AbortError')) {
        job.status = 'cancelled';
        job.stage = '已取消';
        job.error = null;
      } else {
        job.status = 'failed';
        job.error = e.message;
        job.stage = '失败：' + e.message;
      }
      if (this.deps.logger) this.deps.logger.error('job', e.message);
    } finally {
      job.finishedAt = Date.now();
      job._abort = null;
      this.running = false;
      this.current = null;
      this.emit('update', this.serialize(job));
      setTimeout(() => this.pump(), 50);
    }
  }

  isCanceled(job) { return !!job.cancelRequested; }

  async execute(job) {
    const spec = job.spec;
    const { writer, publisher, projects, settings, ai } = this.deps;
    const project = projects.get(spec.projectId);
    if (!project) throw new Error('作品不存在');
    const onEvent = (e) => this.handleEvent(job, e);
    // 真正的取消信号：点「停止」会 abort，正在跑的 HTTP 流与打字循环立刻中断
    const signal = (job._abort && job._abort.signal) || new AbortController().signal;
    const check = () => { if (job.cancelRequested || signal.aborted) throw new Error('任务已取消'); };
    const chaptersPerRun = spec.chaptersPerRun || project.run.chaptersPerRun || 3;

    if (job.type === 'plan') {
      this.update(job, { stage: '生成设定与大纲', percent: 5 });
      const r = await writer.planBook(spec.projectId, { direction: spec.direction, chapters: spec.outlineCount || 12, onEvent });
      this.update(job, { stage: '设定完成', percent: 100 });
      return { meta: r.meta, outline: r.outline.length };
    }

    if (job.type === 'write') {
      this.update(job, { stage: 'AI 创作中', percent: 2 });
      const list = await writer.writeChapters(spec.projectId, { count: chaptersPerRun, targetWords: spec.targetWords, onEvent, signal });
      return { chapters: list.map(c => ({ index: c.index, words: c.words })) };
    }

    if (job.type === 'book') {
      this.update(job, { stage: '新建作品', percent: 5 });
      const drv = await this.deps.getDriver(spec.projectId, spec.platform, onEvent);
      const p0 = projects.get(spec.projectId);
      const meta = {
        title: p0.meta.title || p0.name,
        synopsis: p0.meta.synopsis || p0.direction || '',
        protagonist: p0.meta.protagonist,
        tags: p0.meta.tags || [],
      };
      // 平台上已经有同名作品就不再重复建书（重复跑自动化时最常见的事故）
      const platTitle = spec.platformTitle || (p0.run && p0.run.platformTitle) || '';
      const already = await drv.findExistingBook(platTitle || meta.title).catch(function () { return false; });
      if (already) {
        onEvent({ type: 'meta', text: '平台已存在《' + meta.title + '》，跳过新建，直接复用' });
        projects.update(spec.projectId, { meta: Object.assign({}, p0.meta, { platformCreatedAt: p0.meta.platformCreatedAt || Date.now(), platformLanded: true }) });
        this.update(job, { stage: '沿用已有作品', percent: 100 });
        return { created: false, reused: true, title: meta.title };
      }
      onEvent({ type: 'phase', phase: 'book', text: '开始新建《' + meta.title + '》并填写基本信息…' });
      let landed = false;
      const cover = spec.cover || (this.deps.settings && this.deps.settings.get('publish.cover', '')) || '';
      try {
        landed = await drv.createBook(meta, { isAborted: () => job.cancelRequested || signal.aborted, dryRun: !!spec.dryRun, cover: cover });
      } catch (e) {
        onEvent({ type: 'warn', text: '规则流程失败：' + e.message });
      }
      // 规则流程没搞定 → 交给 AI 操作员根据页面实际情况自己点
      const aiOffline = (() => { try { return ai.mode === 'offline'; } catch (e) { return true; } })();
      if (!landed && !spec.dryRun && spec.useAgent !== false && !aiOffline) {
        const { PageAgent } = require('../sites/agent.js');
        onEvent({ type: 'phase', phase: 'book', text: 'AI 操作员接手：根据页面结构自动完成创建' });
        const agent = new PageAgent({ ai: this.deps.ai, driver: drv, emit: (e) => onEvent(e) });
        const goal = [
          '在作者后台创建一本新书并提交成功。',
          '书名：' + (meta.title || ''),
          '简介：' + String(meta.synopsis || '').slice(0, 120),
          '主角名：' + ((meta.protagonist && meta.protagonist.name) || ''),
          '阅读标签/内容标签：' + [meta.genre].concat(meta.tags || []).filter(Boolean).join('/'),
          '注意：必须先选中男频或女频，标签下拉才有选项；最后点「立即创建」。',
        ].join(' ');
        const res = await agent.run(goal, spec.agentSteps || 14);
        landed = !!res.ok;
        if (!landed) onEvent({ type: 'warn', text: 'AI 操作员未完成：' + (res.note || '') });
      } else if (!landed && aiOffline) {
        onEvent({ type: 'warn', text: '当前是离线引擎，AI 操作员无法接管；请配置大模型或手动完成建书' });
      }
      projects.update(spec.projectId, { meta: Object.assign({}, p0.meta, { platformCreatedAt: Date.now(), platformLanded: !!landed }) });
      this.update(job, { stage: landed ? '作品已创建' : '已提交，等待确认', percent: 100 });
      return { created: true, landed: landed, title: meta.title };
    }

    if (job.type === 'publish') {
      this.update(job, { stage: '准备发布', percent: 2 });
      const drv = await this.deps.getDriver(spec.projectId, spec.platform, onEvent);
      const fresh = projects.get(spec.projectId);
      if (spec.createBook !== false && !(fresh.meta && fresh.meta.platformCreatedAt)) {
        check();
        const meta1 = {
          title: fresh.meta.title || fresh.name,
          synopsis: fresh.meta.synopsis || fresh.direction || '',
          protagonist: fresh.meta.protagonist,
          tags: fresh.meta.tags || [],
        };
        const exist1 = await drv.findExistingBook(meta1.title).catch(function () { return false; });
        if (exist1) onEvent({ type: 'meta', text: '平台已存在《' + meta1.title + '》，沿用，不重复建书' });
        else onEvent({ type: 'phase', phase: 'book', text: '首次发布前先新建《' + meta1.title + '》' });
        const landed1 = exist1 ? true : await drv.createBook(meta1, { isAborted: () => job.cancelRequested || signal.aborted });
        projects.update(spec.projectId, { meta: Object.assign({}, fresh.meta, { platformCreatedAt: Date.now(), platformLanded: !!landed1 }) });
      }
      // 待发布 = 有正文且未发布。失败(written/failed/publishing)的也要重新上传，
      // 并按章节序号升序排队，保证平台上的顺序不会乱。
      let pending = fresh.chapters
        .filter(c => c.content && c.status !== 'published')
        .sort((a, b) => (Number(a.index) || 0) - (Number(b.index) || 0));
      // 自动续传：从上次没传完的地方接着传（spec.resume === true）
      const savedResume = this.pendingResume();
      if (spec.resume && savedResume && savedResume.projectId === spec.projectId) {
        const left = new Set(savedResume.remaining.map(Number));
        const before = pending.length;
        pending = pending.filter(c => left.has(Number(c.index)));
        onEvent({ type: 'phase', phase: 'resume', text: '自动续传：上次还剩 ' + before + ' 章没传，这次从第 ' + (pending[0] ? pending[0].index : '?') + ' 章接着传（共 ' + pending.length + ' 章）' });
      }
      if (spec.onlyIndex) pending = pending.filter(c => Number(c.index) === Number(spec.onlyIndex));
      // 一键重传：只挑失败的，不动其他章节
      if (spec.onlyFailed) pending = pending.filter(c => c.status === 'failed');
      const limit = Number(spec.chaptersPerRun) || 99;
      pending = pending.slice(0, limit);
      if (pending.length) {
        onEvent({ type: 'meta', text: '本轮待发布：' + pending.map(c => c.index).join('、') + '（按序号升序）' });
      }
      if (!pending.length) {
        // 续传任务跑空是正常收尾（上一单刚好把最后一章发完），不该报红
        if (spec.resume) {
          onEvent({ type: 'meta', text: '续传队列已清空，没有需要补传的章节' });
          this.clearResume();
          return { published: [] };
        }
        throw new Error('没有待发布的章节');
      }
      onEvent({ type: 'phase', phase: 'publish', text: spec.dryRunPublish ? '发布试跑：只填内容，不点发布' : '开始发布 ' + pending.length + ' 章' });
      const res = await publisher.run({ project: fresh, chapters: pending, driver: drv, onEvent, signal: signal, dryRunPublish: !!spec.dryRunPublish, fillMeta: !!spec.fillMeta, platformTitle: spec.platformTitle || (fresh.run && fresh.run.platformTitle) || '', bodyMode: spec.bodyMode || (fresh.run && fresh.run.bodyMode) || 'paste', speed: spec.typingSpeed || this.deps.settings.get('typing.speed', 1.8), resumeStore: this.resume, platform: spec.platform });
      // 自动接续：这一单传完如果还剩章，自动开下一单把整本传完（不用一章点一次）
      if (!spec.dryRunPublish && !job.cancelRequested) {
        try {
          const left = this.pendingResume();
          const autoContinue = this.deps.settings.get('publish.autoContinue', true) !== false;
          const hour = new Date().getHours();
          const okCount = res.filter(function (r) { return r && r.ok; }).length;
          if (autoContinue && left && left.projectId === spec.projectId && left.remaining.length &&
              okCount > 0 && hour >= 7 && hour < 24 && !this.continuePending) {
            onEvent({ type: 'meta', text: '还剩 ' + left.remaining.length + ' 章没传，10 秒后自动接着传（不用一章点一次）' });
            this.continuePending = true;
            setTimeout(() => {
              this.continuePending = false;
              if (this.current) return;   // 有别的任务在跑就交给「继续上次」按钮
              this.create({
                type: 'publish', projectId: left.projectId, platform: left.platform || 'fanqie',
                chaptersPerRun: left.remaining.length, resume: true, createBook: false, fillBookMeta: false,
                bodyMode: left.bodyMode || 'paste', platformTitle: left.platformTitle || '',
              });
            }, 10000);
          }
        } catch (e) {}
      }
      return { published: res };
    }

    // autopilot：设定 → 写作 → 发布，循环直到满足自定义章节数量
    const total = spec.chaptersPerRun || chaptersPerRun;
    const batch = Math.min(spec.batchSize || 1, total);
    this.update(job, { stage: '开始自动创作', percent: 1 });
    if (!project.meta.title || !project.outline.length) {
      onEvent({ type: 'phase', phase: 'plan', text: '先生成作品设定与大纲' });
      await writer.planBook(spec.projectId, { direction: spec.direction, chapters: 12, onEvent });
    }
    let written = 0, published = 0;
    let drv = null;

    // 自动新建作品并填基本信息（只在平台侧还没建过时做一次）
    if (spec.createBook !== false && !(project.meta && project.meta.platformCreatedAt)) {
      check();
      const fresh0 = projects.get(spec.projectId);
      const d0 = await this.deps.getDriver(spec.projectId, spec.platform, onEvent);
      const meta0 = {
        title: fresh0.meta.title || fresh0.name,
        synopsis: fresh0.meta.synopsis || fresh0.direction || '',
        protagonist: fresh0.meta.protagonist,
        tags: fresh0.meta.tags || [],
      };
      onEvent({ type: 'phase', phase: 'book', text: '在平台后台新建《' + meta0.title + '》并填写基本信息…' });
      const landed0 = await d0.createBook(meta0, { isAborted: () => job.cancelRequested || signal.aborted, dryRun: !!spec.dryRun });
      projects.update(spec.projectId, { meta: Object.assign({}, fresh0.meta, { platformCreatedAt: Date.now(), platformLanded: !!landed0 }) });
      drv = d0;
    }
    while (written < total) {
      check();
      const n = Math.min(batch, total - written);
      const p0 = (written / total) * 100;
      this.update(job, { stage: 'AI 写作 ' + (written + 1) + '-' + (written + n) + ' 章', percent: p0 });
      const list = await writer.writeChapters(spec.projectId, { count: n, targetWords: spec.targetWords, onEvent, signal });
      written += list.length;
      this.update(job, { percent: ((written / total) * 100) * 0.55 });
      if (spec.autoPublish) {
        check();
        if (!drv) {
          this.update(job, { stage: '打开作者后台', percent: p0 + 2 });
          drv = await this.deps.getDriver(spec.projectId, spec.platform, onEvent);
        }
        const fresh = projects.get(spec.projectId);
        const pending = fresh.chapters.filter(c => c.content && c.status !== 'published' && list.some(l => l.index === c.index));
        if (pending.length) {
          const res = await publisher.run({
            project: fresh, chapters: pending, driver: drv, onEvent,
            signal: signal, fillMeta: published === 0 && spec.fillBookMeta !== false,
            speed: spec.typingSpeed || this.deps.settings.get('typing.speed', 1.8), dryRunPublish: !!spec.dryRunPublish,
            bodyMode: spec.bodyMode || (fresh.run && fresh.run.bodyMode) || 'paste',
          });
          published += res.filter(r => r.ok).length;
        }
      }
      this.update(job, { percent: Math.min(99, (written / total) * 100), detail: '已完成 ' + written + '/' + total + ' 章' });
    }
    return { written: written, published: published };
  }

  handleEvent(job, e) {
    if (!e) return;
    if (e.type === 'chapter:start') {
      job.stage = 'AI 正在写第 ' + e.index + ' 章';
      this.emit('update', this.serialize({ ...job }));
    } else if (e.type === 'chapter:delta') {
      job.detail = '第' + e.index + '章 ' + e.chars + ' 字';
    } else if (e.type === 'usage') {
      // 实时 token 统计（约 5 次/秒）：只更新当前章的实时值，累计在 usage:done 里做
      job.usage = job.usage || { promptTokens: 0, completionTokens: 0, cacheHit: 0, cacheMiss: 0, chapters: 0, ms: 0 };
      job.usage.liveTokens = e.tokens || 0;
      job.usage.liveTps = e.tps || 0;
      job.usage.liveChars = e.chars || 0;
      job.usage.live = true;
    } else if (e.type === 'usage:done') {
      const u = e.usage || {};
      const acc = job.usage || { promptTokens: 0, completionTokens: 0, cacheHit: 0, cacheMiss: 0, chapters: 0, ms: 0 };
      acc.promptTokens = (acc.promptTokens || 0) + (u.promptTokens || 0);
      acc.completionTokens = (acc.completionTokens || 0) + (u.completionTokens || 0);
      acc.cacheHit = (acc.cacheHit || 0) + (u.cacheHit || 0);
      acc.cacheMiss = (acc.cacheMiss || 0) + (u.cacheMiss || 0);
      acc.ms = (acc.ms || 0) + (u.ms || 0);
      acc.tps = u.tps || acc.tps || 0;
      acc.chapters = (acc.chapters || 0) + 1;
      acc.live = false;
      acc.source = u.source || 'estimate';
      job.usage = acc;
    } else if (e.type === 'chapter:done') {
      job.detail = '第' + e.index + '章完成（' + e.words + ' 字）';
    } else if (e.type === 'typing') {
      job.stage = '真人打字模拟：第' + e.index + '章 ' + e.percent.toFixed(0) + '%';
      job.percent = Math.min(100, e.percent);
    } else if (e.type === 'phase') {
      job.stage = e.text;
      job.logs.push({ t: Date.now(), text: e.text, level: 'info' });
    } else if (e.type === 'meta') {
      job.logs.push({ t: Date.now(), text: e.text, level: 'step' });
    } else if (e.type === 'error') {
      job.logs.push({ t: Date.now(), text: '错误：' + e.text, level: 'error' });
    } else if (e.type === 'warn') {
      job.logs.push({ t: Date.now(), text: e.text, level: 'warn' });
    } else if (e.type === 'need-login') {
      job.stage = '等待登录';
      job.logs.push({ t: Date.now(), text: e.text, level: 'warn' });
    }
    this.emit('job:event', { jobId: job.id, event: e });
    this.emit('update', this.serialize(job));
  }
}

module.exports = { JobRunner };
