'use strict';
const { sleep, countWords, truncate } = require('../util/core.js');

function metaOrDefault(meta) { return meta && typeof meta === 'object' ? meta : {}; }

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
    // 看门狗靠它判断「有没有在动」：任何一条事件都算一次心跳
    let lastEventAt = Date.now();
    const emit = (e) => { lastEventAt = Date.now(); if (onEvent) onEvent(e); };
    const pub = this.settings.get('publish');
    const results = [];
    let totalChars = chapters.reduce((s, c) => s + countWords(c.content || ''), 0);
    let doneChars = 0;
    const started = Date.now();

    // 0. 先确认已登录（没登录时后面每一步都会莫名其妙失败，不如在这里停下来等你）
    // 同一个浏览器会话里登录状态已经确认过就不再重复检查（每章都查一次白等好几秒）
    if (typeof driver.openWorkbench === 'function' && !driver.loginChecked) {
      emit({ type: 'phase', phase: 'login', text: '检查作者后台登录状态…' });
      try {
        await driver.openWorkbench({ isAborted: () => signal && signal.aborted });
      } catch (e) {
        throw new Error('登录检查失败：' + e.message);
      }
    }

    // 平台上的作品名可能和本地书名不同（改过名），允许用「平台作品名」覆盖。
    // 提到函数顶层：下面的「失败补传」也要用它重新进作品页。
    const metaForOpen = p.platformTitle
      ? Object.assign({}, metaOrDefault(project.meta), { title: p.platformTitle })
      : metaOrDefault(project.meta);

    // 0.5 再进入这本书的章节页（番茄的编辑器挂在具体作品下，不进作品就找不到「新建章节」）
    if (typeof driver.openBook === 'function') {
      const entered = await driver.openBook(metaForOpen, { isAborted: () => signal && signal.aborted }).catch((e) => {
        emit({ type: 'warn', text: '进入作品失败：' + e.message });
        return false;
      });
      if (!entered && typeof driver.hasEditor === 'function') {
        const has = await driver.hasEditor().catch(() => false);
        if (!has) emit({ type: 'warn', text: '不在作品页，后续「新建章节」可能失败' });
      }
      // 把「章节管理」地址记下来：后面每章直接跳回去，不再重走作品列表
      if (typeof driver.rememberBookNav === 'function') {
        const href = await driver.cdp.eval('location.href').catch(function () { return ''; });
        driver.rememberBookNav(href, metaForOpen.title);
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

    // 2. 逐章（严格按章节序号升序，避免平台上的顺序错乱）
    const ordered = chapters.slice().sort(function (a, b) {
      return (Number(a.index) || 0) - (Number(b.index) || 0);
    });
    const perChapterMs = Number(this.settings.get('publish.chapterTimeoutMs', 0)) || 9 * 60 * 1000;
    // 看门狗：单章「多久没有任何进展」就判卡死（默认 180 秒）
    const stallMs = Number(this.settings.get('publish.stallTimeoutMs', 180000)) || 180000;
    const withWatchdog = async (label, fn) => {
      let timer = null;
      let stallTimer = null;
      let strikes = 0;
      try {
        lastEventAt = Date.now();
        if (stallMs > 0) {
          stallTimer = setInterval(function () {
            const idle = Date.now() - lastEventAt;
            if (idle < stallMs) return;
            strikes += 1;
            lastEventAt = Date.now();
            if (strikes >= 2) {
              emit({ type: 'warn', text: '看门狗：' + label + '已 ' + Math.round(idle / 1000) + ' 秒没有任何进展，中断本章交给重试' });
              if (stallTimer) clearInterval(stallTimer);
              return;
            }
            emit({ type: 'warn', text: '看门狗：' + label + '已 ' + Math.round(idle / 1000) + ' 秒没有进展，先清一次弹层再等' });
            try { if (driver.dismissBlockingModals) driver.dismissBlockingModals(); } catch (e) {}
          }, 15000);
        }
        return await Promise.race([
          fn(),
          new Promise(function (_, reject) {
            timer = setTimeout(function () {
              reject(new Error(label + '超过 ' + Math.round(perChapterMs / 1000) + ' 秒没有进展，已强制跳过（避免整单卡死）'));
            }, perChapterMs);
          }),
          new Promise(function (_, reject) {
            const check = setInterval(function () {
              if (strikes >= 2) { clearInterval(check); reject(new Error('看门狗：' + label + '卡住超过 ' + Math.round(stallMs / 1000) + ' 秒，已中断本章')); }
            }, 5000);
            if (timer && timer.unref) timer.unref();
            setTimeout(function () { clearInterval(check); }, perChapterMs + 5000);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
        if (stallTimer) clearInterval(stallTimer);
      }
    };

    // 断点续传：把「这一轮还剩哪些章」写进文件，崩了/被停了下次能接着传
    const resumeStore = p.resumeStore || null;
    const doneSet = new Set();
    // 剩余章节要按「整本书」算，不能只看这一轮的 ordered：
    // 单章发布（onlyIndex）时 ordered 只有 1 章，按它算会导致剩下 10 章被当成「已传完」而清空续传记录。
    const remainingIdx = function () {
      const all = (project.chapters || []);
      const out = [];
      for (let i = 0; i < all.length; i++) {
        const c = all[i];
        if (!c || !c.content) continue;
        if (c.status === 'published') continue;
        const n = Number(c.index) || 0;
        if (!n || doneSet.has(n)) continue;
        out.push(n);
      }
      out.sort(function (a, b) { return a - b; });
      return out;
    };
    const saveResume = function () {
      if (!resumeStore || p.dryRunPublish) return;
      try {
        resumeStore.save({
          projectId: project.id,
          platform: (p.platform || (project.run && project.run.platform) || 'fanqie'),
          platformTitle: p.platformTitle || '',
          bodyMode: p.bodyMode || 'paste',
          total: remainingIdx().length,
          remaining: remainingIdx(),
        });
      } catch (e) {}
    };
    saveResume();

    for (let i = 0; i < ordered.length; i++) {
      if (signal && signal.aborted) break;
      const ch = ordered[i];
      const base = (doneChars / Math.max(1, totalChars)) * 100;
      emit({ type: 'chapter:begin', index: ch.index, title: ch.title, order: i + 1, total: ordered.length, percent: base });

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
          this.projects.upsertChapter(project.id, { index: ch.index, status: 'published', publishedAt: Date.now(), publishMode: 'skip' });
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
          await withWatchdog('第' + ch.index + '章写入', async () => {
            // 平台上有「待发布/草稿」的同名章节就打开它继续发，别再新建一章（会留重复）
            let openedPending = false;
            if (typeof driver.openPendingChapter === 'function') {
              const backHome = (typeof driver.backToChapterManage === 'function')
                ? await driver.backToChapterManage().catch(function () { return false; })
                : false;
              if (backHome) {
                openedPending = await driver.openPendingChapter(ch.title || ('第' + ch.index + '章')).catch(function () { return false; });
              }
            }
            if (!openedPending) await driver.ensureChapterEditor(ch.index);
            // 章节序号必须真的写进去：序号错了，平台上的顺序就全乱。
            // 'nofield' 表示页面没有这个字段（允许），只有 'mismatch' 才是真错。
            const serialState = await driver.fillChapterSerial(ch.index);
            if (serialState === 'mismatch' || serialState === false) {
              throw new Error('章节序号没写进「' + ch.index + '」，为避免顺序错乱已中止本章');
            }
            await driver.fillChapterTitle(ch.title || ('第' + ch.index + '章'));
            let bodyModeNow = (p && p.bodyMode) || 'paste';
    // 真番茄的编辑器不认程序化粘贴：正文不会进它的文档状态，提交后后台是 0 字。
    // 所以实站一律走逐字打字（粘贴只在仿真站/其他平台用）。
    if (driver && driver.site === 'fanqie' && bodyModeNow === 'paste') {
      bodyModeNow = 'type';
    }
            emit({ type: 'phase', phase: 'typing', text: (bodyModeNow === 'type' ? '开始逐字写入第 ' : '开始粘贴正文：第 ') + ch.index + ' 章（' + countWords(ch.content) + ' 字）' });

            const modeNow = this._forceType ? 'type' : bodyModeNow;
            if (this._forceType) emit({ type: 'warn', text: '上次粘贴的正文平台没保存，本章改用逐字打字' });
            const speedOpt = Object.assign(
              { mode: modeNow },
              (p && Number(p.speed) > 0) ? { speed: Number(p.speed) } : {}
            );
            const typed = await driver.typeContent(ch.content, speedOpt, {
              isAborted: () => (signal && signal.aborted),
              onProgress: (pr) => {
                const overall = ((doneChars + (pr.typed / Math.max(1, pr.total)) * countWords(ch.content)) / Math.max(1, totalChars)) * 100;
                const elapsed = Date.now() - started;
                const eta = overall > 1 ? (elapsed / overall) * (100 - overall) : 0;
                emit({ type: 'typing', index: ch.index, typed: pr.typed, total: pr.total, percent: overall, etaMs: eta });
              },
            });
            if (typed && typed.aborted) { const e = new Error('已取消'); e.aborted = true; throw e; }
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
              return 'dry-run';
            }
            let res = await driver.publish({ timeout: 30000, title: ch.title, isAborted: () => (signal && signal.aborted) });
            if (!res.ok && /提交频繁|稍后再试/.test(String(res.reason || ''))) {
              emit({ type: 'warn', text: '番茄提示「提交频繁」，等 70 秒再试一次' });
              await sleep(70000);
              res = await driver.publish({ timeout: 30000, title: ch.title, isAborted: () => (signal && signal.aborted) });
            }
            if (!res.ok) throw new Error(res.reason || '发布未确认');
            // 页面说「已提交」不算数：回后台查一次这一章到底在不在（真机踩过：界面显示成功，后台一条都没有）
            if (typeof driver.platformChapters === 'function') {
              const head = String(ch.title || '').replace(/^第[0-9一二三四五六七八九十百千]+章[\s　:：、.·-]*/, '').slice(0, 8);
              let found = null;
              for (let w = 0; w < 6; w++) {
                const snap = await driver.platformChapters().catch(function () { return null; });
                if (snap && Array.isArray(snap.items)) {
                  found = snap.items.filter(function (it) {
                    if (Number(it.chapterNo) === Number(ch.index)) return true;
                    return head && String(it.title || '').indexOf(head) >= 0;
                  })[0] || null;
                  if (found) break;
                }
                await sleep(2500);
              }
              if (!found) throw new Error('提交后后台没有这一章（平台没真正接收），已记为失败待重传');
              let expectWords = countWords(ch.content || '');
              let gotWords = Number(found.words) || 0;
              // 番茄的字数统计有延迟：刚提交时后台返回 0，过十几秒才补上。
              // 这里必须等它落定，否则会被误判成「0 字没保存」而反复重传（真机踩过）。
              if (expectWords >= 200 && gotWords <= 0) {
                for (let w2 = 0; w2 < 12; w2++) {
                  await sleep(10000);
                  const snap2 = await driver.platformChapters().catch(function () { return null; });
                  const hit = snap2 && Array.isArray(snap2.items) ? snap2.items.filter(function (it) {
                    if (Number(it.chapterNo) === Number(ch.index)) return true;
                    return head && String(it.title || '').indexOf(head) >= 0;
                  })[0] : null;
                  if (hit) { found = hit; gotWords = Number(hit.words) || 0; if (gotWords > 0) break; }
                }
              }
              if (expectWords >= 200 && gotWords <= 0) {
                // 章建出来了但正文是 0 字：粘贴没进编辑器状态（番茄只存了标题）
                this._forceType = true;
                throw new Error('后台收到的这一章是 0 字（正文没保存），下次改用逐字打字重传');
              }
              emit({ type: 'meta', text: '后台已确认：第' + ch.index + '章在平台上（' + gotWords + ' 字）' });
            }
            return res;
          }).then((r2) => {
            if (r2 === 'dry-run') { results.push({ index: ch.index, ok: true, mode: 'dry-run' }); ok = true; doneChars += countWords(ch.content); return; }
            doneChars += countWords(ch.content);
            this.projects.upsertChapter(project.id, {
              index: ch.index, status: 'published', publishedAt: Date.now(), publishMode: r2.mode,
            });
            doneSet.add(Number(ch.index));
            saveResume();
            emit({ type: 'chapter:done', index: ch.index, title: ch.title, percent: (doneChars / Math.max(1, totalChars)) * 100, mode: r2.mode });
            if (this.logger) this.logger.ok('publish', '第' + ch.index + '章已发布（' + r2.mode + '）');
            results.push({ index: ch.index, ok: true, mode: r2.mode });
            ok = true;
          });
          // 一章发完先回到章节管理页：下一章可以直接点「新建章节」，不用整套导航
          if (typeof driver.backToChapterManage === 'function') {
            await driver.backToChapterManage().catch(function () { return false; });
          }
          await sleep(this.settings.get('publish.chapterGapMs', 2600));
        } catch (e) {
          if (e && e.aborted) { emit({ type: 'warn', text: '已取消' }); return results; }
          if (e && e.skipped) {
            // 夜间等策略性原因：整单停下，章节保持待发布，等窗口内再传
            emit({ type: 'warn', text: e.message });
            this.projects.upsertChapter(project.id, { index: ch.index, status: 'written' });
            results.push({ index: ch.index, ok: false, skipped: true, error: e.message });
            emit({ type: 'done', results: results });
            return results;
          }
          if (this.logger) this.logger.error('publish', '第' + ch.index + '章失败：' + e.message);
          const shot = await driver.takeScreenshot(this.shotDir, 'fail-ch' + ch.index + '-a' + attempt);
          const snap = await (driver.dumpPage ? driver.dumpPage(this.shotDir, 'fail-ch' + ch.index + '-a' + attempt) : Promise.resolve(null));
          emit({ type: 'error', index: ch.index, text: e.message, screenshot: shot, dump: snap, attempt: attempt });
          this.projects.upsertChapter(project.id, { index: ch.index, status: 'failed', error: e.message, lastErrorAt: Date.now() });
          if (attempt > (pub.retry || 0)) {
            results.push({ index: ch.index, ok: false, error: e.message });
            if (pub.stopOnError) {
              emit({ type: 'warn', text: '第' + ch.index + '章仍未成功，按设置停止后续（可在设置里关掉「出错即停」让它继续）' });
              throw e;
            }
          } else {
            emit({ type: 'warn', text: '第' + ch.index + '章重试（' + attempt + '/' + (pub.retry || 0) + '）' });
            await sleep(1200 * attempt);
            // 失败常见原因是「跑出了章节编辑页」：先尝试回到这本书的章节管理页，再重新进入
            try {
              const backHome = (typeof driver.backToChapterManage === 'function')
                ? await driver.backToChapterManage().catch(function () { return false; })
                : false;
              if (!backHome) {
                const back = await driver.openBook(metaForOpen, {});
                if (!back) await driver.go(driver.cdp.wc.getURL());
              } else {
                await driver.gotoChapterManage().catch(function () {});
              }
            } catch (e2) {
              await driver.go(driver.cdp.wc.getURL()).catch(function () {});
            }
          }
        }
      }
    }

    // 3. 失败章节补发：本轮失败的，自动再跑一遍（只补失败，不重发已成功的）
    const autoRetry = this.settings.get('publish.autoRetryFailed', true) !== false;
    const retryBudgetMs = Number(this.settings.get('publish.retryBudgetMs', 0)) || 5 * 60 * 1000;
    const retryStarted = Date.now();
    // 策略性跳过（夜间审核窗口）不是「失败」，补传只会再被拒一次，直接排除
    const failedIdx = results
      .filter(function (r) {
        if (r.ok !== false) return false;
        const why = String(r.error || '');
        if (/夜间|审核工作时间/.test(why)) return false;
        return true;
      })
      .map(function (r) { return r.index; });
    if (autoRetry && failedIdx.length && !(signal && signal.aborted)) {
      emit({ type: 'phase', phase: 'retry', text: '补传本轮失败的 ' + failedIdx.length + ' 章…' });
      for (let k = 0; k < failedIdx.length; k++) {
        if (signal && signal.aborted) break;
        if (Date.now() - retryStarted > retryBudgetMs) {
          emit({ type: 'warn', text: '补传超过 ' + Math.round(retryBudgetMs / 60000) + ' 分钟上限，剩余章节下次再传' });
          break;
        }
        const idx = failedIdx[k];
        const ch = ordered.filter(function (c) { return Number(c.index) === Number(idx); })[0];
        if (!ch) continue;
        // 注意：补传这一路不再用「页面上有同名文字」判定已发布。
        // 章节管理页里连草稿、最近更新卡片都写着章节名，会误判成「已发布」，
        // 结果提交失败却被标成 published（真机踩过：平台上 0 章，本地说已发 2 章）。
        const wasSubmitFail = /未检测到发布成功|发布未确认|确认提交|下一步/.test(String(ch.error || ''));
        if (!wasSubmitFail && typeof driver.chapterExists === 'function') {
          const dup = await driver.chapterExists(ch.title || ('第' + ch.index + '章')).catch(function () { return false; });
          if (dup) {
            this.projects.upsertChapter(project.id, { index: ch.index, status: 'published', publishedAt: Date.now(), publishMode: 'skip' });
            const r0 = results.filter(function (r) { return Number(r.index) === Number(idx); })[0];
            if (r0) { r0.ok = true; r0.mode = 'skip-existing'; }
            emit({ type: 'meta', text: '第' + ch.index + '章平台上已存在，标记为已发布' });
            continue;
          }
        }
        try {
          await withWatchdog('第' + ch.index + '章补传', async () => {
            const inBookNow = (typeof driver.backToChapterManage === 'function')
              ? await driver.backToChapterManage().catch(function () { return false; })
              : false;
            if (!inBookNow) await driver.openBook(metaForOpen, {});
            const pend2 = (typeof driver.openPendingChapter === 'function')
              ? await driver.openPendingChapter(ch.title || ('第' + ch.index + '章')).catch(function () { return false; })
              : false;
            if (!pend2) await driver.ensureChapterEditor(ch.index);
            const serialState2 = await driver.fillChapterSerial(ch.index);
            if (serialState2 === 'mismatch' || serialState2 === false) throw new Error('章节序号没写进「' + ch.index + '」');
            await driver.fillChapterTitle(ch.title || ('第' + ch.index + '章'));
            await driver.typeContent(ch.content, (p && Number(p.speed) > 0) ? { speed: Number(p.speed) } : {}, {
              isAborted: () => (signal && signal.aborted),
            });
            await sleep(this.settings.get('typing.afterTypeDelayMs', 1200));
            let res = await driver.publish({ timeout: 30000, title: ch.title, isAborted: () => (signal && signal.aborted) });
            if (!res.ok && /提交频繁|稍后再试/.test(String(res.reason || ''))) {
              emit({ type: 'warn', text: '番茄提示「提交频繁」，等 70 秒再试一次' });
              await sleep(70000);
              res = await driver.publish({ timeout: 30000, title: ch.title, isAborted: () => (signal && signal.aborted) });
            }
            if (!res.ok) throw new Error(res.reason || '发布未确认');
            // 页面说「已提交」不算数：回后台查一次这一章到底在不在（真机踩过：界面显示成功，后台一条都没有）
            if (typeof driver.platformChapters === 'function') {
              const head = String(ch.title || '').replace(/^第[0-9一二三四五六七八九十百千]+章[\s　:：、.·-]*/, '').slice(0, 8);
              let found = null;
              for (let w = 0; w < 6; w++) {
                const snap = await driver.platformChapters().catch(function () { return null; });
                if (snap && Array.isArray(snap.items)) {
                  found = snap.items.filter(function (it) {
                    if (Number(it.chapterNo) === Number(ch.index)) return true;
                    return head && String(it.title || '').indexOf(head) >= 0;
                  })[0] || null;
                  if (found) break;
                }
                await sleep(2500);
              }
              if (!found) throw new Error('提交后后台没有这一章（平台没真正接收），已记为失败待重传');
              let expectWords = countWords(ch.content || '');
              let gotWords = Number(found.words) || 0;
              // 番茄的字数统计有延迟：刚提交时后台返回 0，过十几秒才补上。
              // 这里必须等它落定，否则会被误判成「0 字没保存」而反复重传（真机踩过）。
              if (expectWords >= 200 && gotWords <= 0) {
                for (let w2 = 0; w2 < 12; w2++) {
                  await sleep(10000);
                  const snap2 = await driver.platformChapters().catch(function () { return null; });
                  const hit = snap2 && Array.isArray(snap2.items) ? snap2.items.filter(function (it) {
                    if (Number(it.chapterNo) === Number(ch.index)) return true;
                    return head && String(it.title || '').indexOf(head) >= 0;
                  })[0] : null;
                  if (hit) { found = hit; gotWords = Number(hit.words) || 0; if (gotWords > 0) break; }
                }
              }
              if (expectWords >= 200 && gotWords <= 0) {
                // 章建出来了但正文是 0 字：粘贴没进编辑器状态（番茄只存了标题）
                this._forceType = true;
                throw new Error('后台收到的这一章是 0 字（正文没保存），下次改用逐字打字重传');
              }
              emit({ type: 'meta', text: '后台已确认：第' + ch.index + '章在平台上（' + gotWords + ' 字）' });
            }
            return res;
          }).then((r3) => {
            doneChars += countWords(ch.content);
            this.projects.upsertChapter(project.id, { index: ch.index, status: 'published', publishedAt: Date.now(), publishMode: r3.mode, error: '' });
            const r0 = results.filter(function (r) { return Number(r.index) === Number(idx); })[0];
            if (r0) { r0.ok = true; r0.mode = r3.mode + '+retry'; r0.error = ''; }
            emit({ type: 'chapter:done', index: ch.index, title: ch.title, percent: (doneChars / Math.max(1, totalChars)) * 100, mode: r3.mode });
            if (this.logger) this.logger.ok('publish', '第' + ch.index + '章补传成功（' + r3.mode + '）');
          });
        } catch (e) {
          const shot = await driver.takeScreenshot(this.shotDir, 'fail-ch' + ch.index + '-retry');
          emit({ type: 'error', index: ch.index, text: '补传仍失败：' + e.message, screenshot: shot });
          this.projects.upsertChapter(project.id, { index: ch.index, status: 'failed', error: e.message, lastErrorAt: Date.now() });
        }
      }
    }

    // 收工：撤掉模拟桌面视口，浏览器面板恢复成正常显示
    if (typeof driver.releaseViewport === 'function') {
      await driver.releaseViewport().catch(function () { return false; });
    }
    // 全部发完就清掉续传记录；没发完就留着，下次启动接着传
    if (resumeStore && remainingIdx().length === 0) { try { resumeStore.clear(); } catch (e) {} }
    else if (resumeStore) saveResume();

    // 自动识别「有没有传到最新章节」：拿平台上的最新章节号和本地最新章比
    try {
      if (typeof driver.platformProgress === 'function') {
        const prog = await driver.platformProgress();
        const localMax = (project.chapters || []).reduce(function (m, c) {
          return c && c.content ? Math.max(m, Number(c.index) || 0) : m;
        }, 0);
        if (prog) {
          const gap = Math.max(0, localMax - Number(prog.maxIndex || 0));
          emit({
            type: gap ? 'warn' : 'meta',
            text: '平台最新第 ' + (prog.maxIndex || 0) + ' 章 / 本地最新第 ' + localMax + ' 章：' +
              (gap ? ('还差 ' + gap + ' 章没上传') : '已追平最新章节'),
          });
          if (gap) emit({ type: 'meta', text: '剩余章节会留在续传队列里，下次发布会自动接着传' });
        }
      }
    } catch (e) {}

    emit({ type: 'done', results: results });
    return results;
  }
}

module.exports = { Publisher };
