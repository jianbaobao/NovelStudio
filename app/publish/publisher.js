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

    // 0. 先确认已登录（没登录时后面每一步都会莫名其妙失败，不如在这里停下来等你）
    if (typeof driver.openWorkbench === 'function') {
      emit({ type: 'phase', phase: 'login', text: '检查作者后台登录状态…' });
      try {
        await driver.openWorkbench({ isAborted: () => signal && signal.aborted });
      } catch (e) {
        throw new Error('登录检查失败：' + e.message);
      }
    }

    // 0.5 再进入这本书的章节页（番茄的编辑器挂在具体作品下，不进作品就找不到「新建章节」）
    if (typeof driver.openBook === 'function') {
      // 平台上的作品名可能和本地书名不同（改过名），允许用「平台作品名」覆盖
      const metaForOpen = p.platformTitle
        ? Object.assign({}, project.meta, { title: p.platformTitle })
        : project.meta;
      const entered = await driver.openBook(metaForOpen, { isAborted: () => signal && signal.aborted }).catch((e) => {
        emit({ type: 'warn', text: '进入作品失败：' + e.message });
        return false;
      });
      if (!entered && typeof driver.hasEditor === 'function') {
        const has = await driver.hasEditor().catch(() => false);
        if (!has) emit({ type: 'warn', text: '不在作品页，后续「新建章节」可能失败' });
      }
    }

    // 1. 作品信息（只有建书页才有这些字段；作品页上找不到属于正常，静默跳过）
    if (pub.fillBookMeta && p.fillMeta) {
      emit({ type: 'phase', phase: 'meta', text: '检查作品信息（不存在则跳过）' });
      try {
        const filled = await driver.fillBookMeta(project.meta, emit, { submit: false });
        if (!filled) emit({ type: 'meta', text: '当前页没有作品信息字段，跳过（正常）' });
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

      // 番茄要求单章不少于 1000 字才能发布，太短先提醒（不阻断）
      const words = countWords(ch.content || '');
      if (words < 1000) {
        emit({ type: 'warn', text: '第' + ch.index + '章只有 ' + words + ' 字，番茄通常要求单章 ≥1000 字，可能无法发布' });
      }

      // 平台已有同名章节就不再重复发（本地区状态可能落后于真实平台）
      if (pub.skipExisting !== false && typeof driver.chapterExists === 'function') {
        const dup = await driver.chapterExists(ch.title || ('第' + ch.index + '章')).catch(function () { return false; });
        if (dup) {
          emit({ type: 'meta', text: '平台已有「' + (ch.title || ('第' + ch.index + '章')) + '」，跳过这一章' });
          this.projects.upsertChapter(project.id, { index: ch.index, status: 'published', publishedAt: Date.now(), publishMode: 'skip-existing' });
          results.push({ index: ch.index, ok: true, mode: 'skip-existing' });
          doneChars += countWords(ch.content);
          continue;
        }
      }

      let attempt = 0;
      let ok = false;
      while (attempt <= (pub.retry || 0) && !ok) {
        attempt++;
        try {
          await driver.ensureChapterEditor(ch.index);
          await driver.fillChapterSerial(ch.index);
          await driver.fillChapterTitle(ch.title || ('第' + ch.index + '章'));
          emit({ type: 'phase', phase: 'typing', text: '开始逐字写入第 ' + ch.index + ' 章（' + countWords(ch.content) + ' 字）' });

          // 没显式给 speed 时不要传，交给 driver 用设置里的默认速度（否则会强制成 1×，慢一倍）
          const speedOpt = (p && Number(p.speed) > 0) ? { speed: Number(p.speed) } : {};
          const typed = await driver.typeContent(ch.content, speedOpt, {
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

          if (p && p.dryRunPublish) {
            emit({ type: 'meta', text: '第' + ch.index + '章已填好，试跑模式不点发布' });
            this.projects.upsertChapter(project.id, { index: ch.index, verifyWords: pageWords, status: 'written' });
            results.push({ index: ch.index, ok: true, mode: 'dry-run' });
            doneChars += countWords(ch.content);
            break;
          }
          const res = await driver.publish({ timeout: 30000, title: ch.title, isAborted: () => (signal && signal.aborted) });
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
          const snap = await (driver.dumpPage ? driver.dumpPage(this.shotDir, 'fail-ch' + ch.index + '-a' + attempt) : Promise.resolve(null));
          emit({ type: 'error', index: ch.index, text: e.message, screenshot: shot, dump: snap, attempt: attempt });
          this.projects.upsertChapter(project.id, { index: ch.index, status: 'failed', error: e.message });
          if (attempt > (pub.retry || 0)) {
            results.push({ index: ch.index, ok: false, error: e.message });
            if (pub.stopOnError) throw e;
          } else {
            emit({ type: 'warn', text: '第' + ch.index + '章重试（' + attempt + '/' + (pub.retry || 0) + '）' });
            await sleep(1200 * attempt);
            // 失败常见原因是「跑出了章节编辑页」：先尝试回到这本书的章节管理页，再重新进入
            try {
              const back = await driver.openBook(metaForOpen, {});
              if (!back) await driver.go(driver.cdp.wc.getURL());
            } catch (e2) {
              await driver.go(driver.cdp.wc.getURL()).catch(function () {});
            }
          }
        }
      }
    }
    emit({ type: 'done', results: results });
    return results;
  }
}

module.exports = { Publisher };
