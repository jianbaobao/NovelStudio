'use strict';
const { sleep, countWords, truncate } = require('../util/core.js');

class Publisher {
  constructor(opts) {
    this.settings = opts.settings;
    this.projects = opts.projects;
    this.logger = opts.logger;
    this.shotDir = opts.shotDir;
  }

  progress(pct, etaMs, extra) {
    return Math.max(0, Math.min(100, Math.round(pct)));
  }

  /**
   * 把章节逐字“敲”进作者后台并发布
   * @param {object} p
   * @param {object} p.project 项目
   * @param {Array} p.chapters 章节数组（含 index/title/content）
   * @param {object} p.driver SiteDriver 实例
   * @param {function} p.onEvent 事件回调
   * @param {object} p.signal AbortSignal
   */
  async run(p) {
    const { project, chapters, driver, onEvent, signal } = p;
    const emit = (e) => { if (onEvent) onEvent(e); };
    const pub = this.settings.get('publish');
    const results = [];
    let totalChars = chapters.reduce((s, c) => s + countWords(c.content || ''), 0);
    let doneChars = 0;
    const started = Date.now();

    // 1. 作品信息
    if (pub.fillBookMeta && p.fillMeta) {
      emit({ type: 'phase', phase: 'meta', text: '正在填写作品信息（书名 / 简介 / 主角 / 标签）' });
      try {
        await driver.fillBookMeta(project.meta, emit);
      } catch (e) {
        emit({ type: 'warn', text: '作品信息填写失败：' + e.message });
        if (pub.stopOnError) throw e;
      }
    }

    // 2. 逐章
    for (let i = 0; i < chapters.length; i++) {
      if (signal && signal.aborted) break;
      const ch = chapters[i];
      const base = (doneChars / Math.max(1, totalChars)) * 100;
      emit({ type: 'chapter:begin', index: ch.index, title: ch.title, order: i + 1, total: chapters.length, percent: base });

      let attempt = 0;
      let ok = false;
      while (attempt <= (pub.retry || 0) && !ok) {
        attempt++;
        try {
          await driver.ensureChapterEditor(ch.index);
          await driver.fillChapterTitle(ch.title || ('第' + ch.index + '章'));
          emit({ type: 'phase', phase: 'typing', text: '开始逐字写入第 ' + ch.index + ' 章（' + countWords(ch.content) + ' 字）' });

          const typed = await driver.typeContent(ch.content, { speed: p.speed || 1 }, {
            isAborted: () => (signal && signal.aborted),
            onProgress: (pr) => {
              const overall = ((doneChars + (pr.typed / Math.max(1, pr.total)) * countWords(ch.content)) / Math.max(1, totalChars)) * 100;
              const elapsed = Date.now() - started;
              const eta = overall > 1 ? (elapsed / overall) * (100 - overall) : 0;
              emit({ type: 'typing', index: ch.index, typed: pr.typed, total: pr.total, percent: overall, etaMs: eta });
            },
          });
          if (typed && typed.aborted) { emit({ type: 'warn', text: '已取消' }); return results; }

          await sleep(this.settings.get('typing.afterTypeDelayMs', 1200));

          // 发布前校验：页面里实际落下的字数应与本地一致，防止漏字/被编辑器截断
          const pageWords = await driver.currentWords().catch(() => 0);
          const localWords = countWords(ch.content);
          if (pageWords > 0 && localWords > 0 && pageWords < localWords * 0.95) {
            emit({ type: 'warn', text: '第' + ch.index + '章页面字数(' + pageWords + ')少于本地(' + localWords + ')，可能漏字，已继续发布' });
          }
          this.projects.upsertChapter(project.id, { index: ch.index, verifyWords: pageWords });

          const res = await driver.publish({ timeout: 30000 });
          if (!res.ok) throw new Error(res.reason || '发布未确认');

          doneChars += countWords(ch.content);
          this.projects.upsertChapter(project.id, {
            index: ch.index, status: 'published', publishedAt: Date.now(), publishMode: res.mode,
          });
          emit({ type: 'chapter:done', index: ch.index, title: ch.title, percent: (doneChars / Math.max(1, totalChars)) * 100, mode: res.mode });
          if (this.logger) this.logger.ok('publish', '第' + ch.index + '章已发布（' + res.mode + '）');
          results.push({ index: ch.index, ok: true, mode: res.mode });
          ok = true;
          await sleep(this.settings.get('publish.chapterGapMs', 2600));
        } catch (e) {
          if (this.logger) this.logger.error('publish', '第' + ch.index + '章失败：' + e.message);
          const shot = await driver.takeScreenshot(this.shotDir, 'fail-ch' + ch.index + '-a' + attempt);
          emit({ type: 'error', index: ch.index, text: e.message, screenshot: shot, attempt: attempt });
          this.projects.upsertChapter(project.id, { index: ch.index, status: 'failed', error: e.message });
          if (attempt > (pub.retry || 0)) {
            results.push({ index: ch.index, ok: false, error: e.message });
            if (pub.stopOnError) throw e;
          } else {
            emit({ type: 'warn', text: '第' + ch.index + '章重试（' + attempt + '/' + (pub.retry || 0) + '）' });
            await driver.go(driver.cdp.wc.getURL());
          }
        }
      }
    }
    emit({ type: 'done', results: results });
    return results;
  }
}

module.exports = { Publisher };
