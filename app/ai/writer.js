'use strict';
const { truncate, countWords, sleep, sanitizeContent } = require('../util/core.js');

class Writer {
  constructor({ ai, projects, training, knowledge, settings, logger }) {
    this.ai = ai;
    this.projects = projects;
    this.training = training;
    this.knowledge = knowledge || null;
    this.settings = settings;
    this.logger = logger;
  }

  emit(onEvent, payload) { if (onEvent) { try { onEvent(payload); } catch (e) {} } }

  /** 根据方向生成整本书设定 + 大纲 */
  async planBook(projectId, { direction, chapters = 12, onEvent } = {}) {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('作品不存在');
    const dir = direction !== undefined ? direction : project.direction;
    this.emit(onEvent, { type: 'phase', phase: 'plan', text: '正在推演题材、书名与开篇结构…' });
    const plan = await this.ai.plan({
      direction: dir,
      count: Math.max(chapters, 8),
      platform: project.run.platform === 'qimao' ? '七猫中文网' : '番茄小说',
      // 设定阶段也上报实时用量，主界面才有东西可显示
      onProgress: (u) => { this.emit(onEvent, Object.assign({ type: 'usage' }, u)); },
    });
    if (this.ai.lastUsage) this.emit(onEvent, { type: 'usage:done', usage: this.ai.lastUsage });
    const meta = {
      title: plan.title || project.meta.title || project.name,
      genre: plan.genre || '都市异能',
      subGenre: plan.subGenre || '',
      tags: plan.tags || [],
      synopsis: plan.synopsis || '',
      protagonist: plan.protagonist || project.meta.protagonist,
      supporting: plan.supporting || [],
      goldenFinger: plan.goldenFinger || '',
      worldview: plan.worldview || '',
      tone: plan.tone || '',
    };
    if (plan.style) {
      project.style = Object.assign({}, project.style, {
        perspective: plan.style.perspective || project.style.perspective,
        pacing: plan.style.pacing || project.style.pacing,
        dialogueRatio: typeof plan.style.dialogueRatio === 'number' ? plan.style.dialogueRatio : project.style.dialogueRatio,
      });
    }
    const outline = (plan.outline || []).map((o, i) => ({
      index: o.index || i + 1,
      volume: o.volume || 1,
      title: o.title || ('第' + (i + 1) + '章'),
      goal: o.goal || '',
      conflict: o.conflict || '',
      twist: o.twist || '',
      hook: o.hook || '',
      status: 'planned',
    }));
    this.projects.update(projectId, { direction: dir, meta, outline, style: project.style, engine: plan.engine || this.ai.mode });
    this.emit(onEvent, { type: 'phase', phase: 'plan', text: '设定完成：《' + meta.title + '》 ' + meta.genre });
    if (this.logger) this.logger.ok('writer', '生成设定与大纲：' + meta.title + '（' + outline.length + ' 章）');
    return { meta, outline };
  }

  async ensureOutline(projectId, needIndex) {
    const p = this.projects.get(projectId);
    if (!p) throw new Error('作品不存在');
    if (p.outline.some(o => o.index === needIndex)) return p.outline.find(o => o.index === needIndex);
    const last = p.outline[p.outline.length - 1] || {};
    const item = {
      index: needIndex,
      volume: Math.ceil(needIndex / 12),
      title: '第' + needIndex + '章 ' + ['破局', '暗涌', '锋芒', '残局', '逆流'][needIndex % 5],
      goal: '推进主线：' + truncate(p.meta.synopsis || p.direction || '主角继续逼近目标', 40),
      conflict: '新的阻力出现，旧的关系被重新洗牌',
      twist: '对手的底牌比预想中更深',
      hook: '一个不该出现的人出现在门口',
      status: 'planned',
      auto: true,
    };
    p.outline.push(item);
    this.projects.update(projectId, { outline: p.outline });
    return item;
  }

  async refsFor(project, outlineItem) {
    if (!this.settings.get('writing.useTrainingRefs', true)) return [];
    const refs = [];
    const query = (outlineItem && (outlineItem.goal + ' ' + outlineItem.conflict) || '') + ' ' + (project.meta.tone || '');
    // 训练库 / 知识库可能是远程服务适配器（返回 Promise），统一 await
    try {
      const t = await this.training.references({
        genre: project.meta.genre,
        count: this.settings.get('writing.refsCount', 4),
        extraQuery: query,
      });
      if (Array.isArray(t)) refs.push.apply(refs, t);
    } catch (e) { /* 训练库不可用时忽略 */ }
    // 知识库（只读挂载）优先取技法/结构类片段，作为写法参考
    if (this.knowledge) {
      try {
        const kbRefs = (await this.knowledge.references({ genre: project.meta.genre, query: query, count: 2 })) || [];
        for (let i = 0; i < kbRefs.length; i++) {
          refs.push({ text: kbRefs[i].text, category: kbRefs[i].category, name: kbRefs[i].name, source: 'kb' });
        }
      } catch (e) { /* 知识库未建索引时忽略 */ }
    }
    return refs;
  }

  async writeChapters(projectId, { count = 3, targetWords, onEvent, signal } = {}) {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('作品不存在');
    // 索引没建好时不要阻塞首章：后台建，这一轮先按「无素材引用」写，下一章自然用上
    if (this.training && this.training.ensureReady && !this.training.index) {
      this.training.ensureReady().catch(function () {});
    }
    const words = targetWords || project.run.targetWordsPerChapter || 2600;
    const results = [];
    let index = this.projects.nextChapterIndex(projectId);
    for (let n = 0; n < count; n++) {
      if (signal && signal.aborted) break;
      const item = await this.ensureOutline(projectId, index);
      const fresh = this.projects.get(projectId);
      const ctx = this.projects.context(projectId);
      const prevChapter = fresh.chapters.filter(c => c.content && c.index < index).slice(-1)[0];
      const prevTail = prevChapter ? truncate(prevChapter.content.slice(-420), 420) : '';
      const refs = await this.refsFor(fresh, item);
      this.emit(onEvent, { type: 'chapter:start', index, title: item.title, refs: refs.length });
      let buf = '';
      let lastEmit = 0;
      // 单章失败自动重试一次；仍失败则记错并跳过本章，不中断整个批量
      let res = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          res = await this.ai.chapter({
            ctx, outlineItem: item, targetWords: words, refs, prevTail, signal,
            platform: fresh.run.platform === 'qimao' ? '七猫中文网' : '番茄小说',
            onDelta: (d) => {
              buf += d;
              const now = Date.now();
              if (now - lastEmit > 90) {
                lastEmit = now;
                this.emit(onEvent, { type: 'chapter:delta', index, text: buf, chars: buf.length });
              }
            },
            // 实时 token 统计：约 5 次/秒，界面上的 tok/s 靠它刷新
            onProgress: (u) => { this.emit(onEvent, Object.assign({ type: 'usage', index: index }, u)); },
          });
          break;
        } catch (e) {
          if (signal && signal.aborted) throw e;
          if (attempt === 0) {
            this.emit(onEvent, { type: 'warn', index, text: '第' + index + '章生成失败，自动重试一次…' });
            await sleep(1500);
          } else {
            this.emit(onEvent, { type: 'error', index, text: '第' + index + '章生成失败：' + e.message });
            if (this.logger) this.logger.error('writer', '第' + index + '章失败：' + e.message);
            res = null;
          }
        }
      }
      if (!res) {
        results.push({ index: index, title: item.title, words: 0, content: '', error: '生成失败' });
        index++;
        continue;
      }
      // 模型偶尔会把「不要写章节号/字数控制在…」这类提示词抄进正文，这里统一清掉
      const isQimao = (fresh.run && fresh.run.platform) === 'qimao';
      let content = sanitizeContent(res.content);
      if (isQimao) {
        // 七猫审核严格：先做安全的轻度清理，再体检并把问题报给界面
        const core = require('../util/core.js');
        content = core.sanitizeContent(core.polishText(content));
        const chk = core.styleCheck(content);
        if (!chk.ok) {
          this.emit(onEvent, {
            type: 'warn',
            text: '七猫文笔体检发现 ' + chk.issues.length + ' 类问题：' +
              chk.issues.map(function (i) { return i.label + '×' + i.count; }).join('、'),
          });
        } else {
          this.emit(onEvent, { type: 'meta', text: '七猫文笔体检通过' });
        }
      }
      const w = countWords(content);
      const cleanTitle = String(item.title || '').replace(/^\s*第[0-9一二三四五六七八九十百千]+章[\s　:：、.·-]*/, '').trim();
      this.projects.upsertChapter(projectId, {
        index, title: cleanTitle || item.title, content, summary: res.summary,
        words: w, status: 'written', engine: res.engine || this.ai.mode,
      });
      // 这一章的 token 用量（API 有 usage 时用真实值，否则为估算）落库，供统计与补录
      const usage = this.ai.lastUsage || null;
      if (usage) {
        try {
          this.projects.upsertChapter(projectId, { index: index, usage: {
            promptTokens: usage.promptTokens, completionTokens: usage.completionTokens,
            cacheHit: usage.cacheHit, cacheMiss: usage.cacheMiss, tps: usage.tps,
            ms: usage.ms, source: usage.source,
          } });
        } catch (e) { /* 统计失败不影响写作 */ }
      }
      this.emit(onEvent, { type: 'chapter:done', index, title: cleanTitle || item.title, words: w, content, usage });
      if (usage) {
        this.emit(onEvent, { type: 'usage:done', index: index, usage: usage });
      }
      if (this.logger) this.logger.ok('writer', '第' + index + '章完成 · ' + w + ' 字');
      results.push({ index, title: item.title, words: w, content });
      index++;
      await sleep(120);
    }
    return results;
  }
}

module.exports = { Writer };
